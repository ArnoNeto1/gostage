import type { AssetRecord, Project } from '../domain/types'
import { getProjectAssets, toAssetMeta } from '../persistence/assetRepo'
import { flushAutosave } from '../persistence/autosave'
import { getProject } from '../persistence/projectRepo'
import type { BackupKind } from './autoCopyRules'
import { crc32, crc32OfBlob } from './crc32'
import { BackupError, MANIFEST_PATH, MAX_BACKUP_BYTES, assetPath, buildManifest, referencedAssetIds } from './format'
import { writeToWritable, zipLayout, zipSize, type WritableLike, type ZipEntry, type ZipPart } from './zipWriter'

export type BackupProgress = (message: string) => void

/** Backup pronto para gravar: as partes do .zip (os áudios entram como os próprios Blobs, sem cópia). */
export interface BackupBundle {
  /** O evento como foi copiado (lido do banco depois de gravar o que estava pendente). */
  project: Project
  parts: ZipPart[]
  /** Tamanho exato do arquivo (bytes). */
  size: number
}

export interface PrepareOptions {
  onProgress?: BackupProgress
  /** Interrompe a conferência dos áudios (a cópia automática para quando o som começa). */
  signal?: AbortSignal
  now?: Date
}

/** CRC de cada áudio já conferido nesta sessão: o arquivo de um áudio nunca muda (arquivo novo = id novo). */
const crcCache = new Map<string, { size: number; crc: number }>()

async function assetCrc(record: AssetRecord, signal?: AbortSignal): Promise<number> {
  const cached = crcCache.get(record.id)
  if (cached && cached.size === record.blob.size) return cached.crc
  const crc = await crc32OfBlob(record.blob, signal)
  crcCache.set(record.id, { size: record.blob.size, crc })
  return crc
}

const encoder = new TextEncoder()

/**
 * Prepara o backup de um evento salvo: grava o que estiver pendente, lê o evento do banco e leva só
 * os áudios que ele usa. Confere o tamanho ANTES de ler qualquer áudio e calcula o CRC de cada um
 * lendo em fluxo (em cache). Mesmo conteúdo e nomes de sempre: `stagecue.json` + `audio/<id><ext>`.
 * `null` = o evento não existe mais.
 */
export async function prepareBackup(projectId: string, options: PrepareOptions = {}): Promise<BackupBundle | null> {
  const { onProgress, signal, now = new Date() } = options
  await flushAutosave()
  const project = await getProject(projectId)
  if (!project) return null
  const used = referencedAssetIds(project)
  const records = (await getProjectAssets(projectId)).filter((record) => used.has(record.id))
  const manifest = encoder.encode(JSON.stringify(buildManifest(project, records.map(toAssetMeta), now), null, 2))

  const size = zipSize([
    { name: MANIFEST_PATH, size: manifest.byteLength },
    ...records.map((record) => ({ name: assetPath(record), size: record.blob.size })),
  ])
  if (size > MAX_BACKUP_BYTES) {
    throw new BackupError('Os áudios deste evento passam de 2 GB: a cópia de segurança ficaria grande demais para importar depois.')
  }

  const entries: ZipEntry[] = [{ name: MANIFEST_PATH, data: manifest, crc: crc32(manifest), date: now }]
  for (const [index, record] of records.entries()) {
    onProgress?.(`Conferindo áudio ${index + 1} de ${records.length}…`)
    entries.push({ name: assetPath(record), data: record.blob, crc: await assetCrc(record, signal), date: new Date(record.createdAt) })
  }
  const layout = zipLayout(entries)
  return { project, parts: layout.parts, size: layout.size }
}

/** O .zip inteiro como um Blob (as partes referenciam os Blobs dos áudios: nada é copiado). */
export async function exportProjectZip(projectId: string, onProgress?: BackupProgress): Promise<Blob> {
  const bundle = await prepareBackup(projectId, { onProgress })
  if (!bundle) throw new BackupError('Evento não encontrado.')
  return new Blob(bundle.parts, { type: 'application/zip' })
}

// ---------------------------------------------------------------------------
// Onde salvar (exportação manual)
// ---------------------------------------------------------------------------

interface SaveHandleLike {
  name: string
  createWritable(): Promise<WritableLike>
}

type SaveFilePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<SaveHandleLike>

export interface SaveTarget {
  /** Para a mensagem final ("Cópia salva: ..."). */
  readonly description: string
  /** Nome do arquivo gravado (vai para o registro da última cópia). */
  readonly fileName: string
  /**
   * Como entra no registro da última cópia: 'manual' = seletor de arquivo (o navegador confirma a
   * gravação); 'download' = download comum, sem confirmação de que o arquivo foi salvo.
   */
  readonly recordKind: Extract<BackupKind, 'manual' | 'download'>
  /** Grava o backup. `onProgress` recebe a fração gravada (0–1). */
  save(bundle: BackupBundle, onProgress?: (fraction: number) => void): Promise<void>
  /** Grava um arquivo pequeno já pronto na memória (a planilha do ECAD). */
  saveBytes(bytes: Uint8Array): Promise<void>
}

/** O tipo de arquivo que o seletor de salvar oferece. */
export interface SaveFileKind {
  description: string
  mime: string
  extension: string
}

export const ZIP_FILE: SaveFileKind = { description: 'Cópia de segurança do GoStage', mime: 'application/zip', extension: '.zip' }
export const XLSX_FILE: SaveFileKind = {
  description: 'Planilha do ECAD',
  mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  extension: '.xlsx',
}

/**
 * Pergunta onde salvar ANTES de montar o backup: o seletor do Chrome/Edge só abre logo depois do
 * clique (e com ele dá para salvar direto no pendrive). Sem seletor, vira download comum.
 * `null` = o operador cancelou.
 */
export async function chooseSaveTarget(fileName: string, kind: SaveFileKind = ZIP_FILE): Promise<SaveTarget | null> {
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (picker) {
    try {
      const handle = await picker.call(window, {
        suggestedName: fileName,
        types: [{ description: kind.description, accept: { [kind.mime]: [kind.extension] } }],
      })
      return {
        description: handle.name,
        fileName: handle.name,
        recordKind: 'manual',
        save: async (bundle, onProgress) =>
          writeToWritable(await handle.createWritable(), bundle.parts, {
            onProgress: (written, total) => onProgress?.(total > 0 ? written / total : 1),
          }),
        saveBytes: async (bytes) => writeToWritable(await handle.createWritable(), [new Blob([bytes as BlobPart], { type: kind.mime })]),
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null
      // Seletor indisponível neste momento: segue com o download comum.
    }
  }
  return {
    description: `${fileName} (pasta de downloads)`,
    fileName,
    recordKind: 'download',
    save: async (bundle) => downloadBlob(new Blob(bundle.parts, { type: kind.mime }), fileName),
    saveBytes: async (bytes) => downloadBlob(new Blob([bytes as BlobPart], { type: kind.mime }), fileName),
  }
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  // O download começa de forma assíncrona: revoga só depois.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
