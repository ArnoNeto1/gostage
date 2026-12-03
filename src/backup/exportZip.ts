import JSZip from 'jszip'
import type { AssetRecord, Project } from '../domain/types'
import { getProjectAssets, toAssetMeta } from '../persistence/assetRepo'
import { flushAutosave } from '../persistence/autosave'
import { getProject } from '../persistence/projectRepo'
import { BackupError, MANIFEST_PATH, MAX_BACKUP_BYTES, assetPath, buildManifest, referencedAssetIds } from './format'

export type BackupProgress = (message: string) => void

/** Monta o .stagecue.zip: manifesto comprimido + áudios sem recompressão (MP3/M4A já vêm comprimidos). */
export async function buildBackupZip(
  project: Project,
  records: readonly AssetRecord[],
  onProgress?: BackupProgress,
): Promise<Blob> {
  const zip = new JSZip()
  const manifest = buildManifest(project, records.map(toAssetMeta))
  zip.file(MANIFEST_PATH, JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' })
  for (const [index, record] of records.entries()) {
    onProgress?.(`Lendo áudio ${index + 1} de ${records.length}…`)
    zip.file(assetPath(record), await record.blob.arrayBuffer(), {
      binary: true,
      compression: 'STORE',
      date: new Date(record.createdAt),
    })
  }
  let lastPercent = -1
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip' }, (meta) => {
    const percent = Math.floor(meta.percent)
    if (percent === lastPercent) return
    lastPercent = percent
    onProgress?.(`Montando a cópia… ${percent}%`)
  })
}

/** Backup de um evento salvo: grava o que estiver pendente e leva só os áudios que o evento usa. */
export async function exportProjectZip(projectId: string, onProgress?: BackupProgress): Promise<Blob> {
  await flushAutosave()
  const project = await getProject(projectId)
  if (!project) throw new BackupError('Evento não encontrado.')
  const used = referencedAssetIds(project)
  const records = (await getProjectAssets(projectId)).filter((record) => used.has(record.id))
  const total = records.reduce((sum, record) => sum + record.blob.size, 0)
  if (total > MAX_BACKUP_BYTES) {
    throw new BackupError('Os áudios deste evento passam de 2 GB: a cópia de segurança ficaria grande demais para montar.')
  }
  return buildBackupZip(project, records, onProgress)
}

// ---------------------------------------------------------------------------
// Onde salvar
// ---------------------------------------------------------------------------

interface WritableLike {
  write(data: Blob): Promise<void>
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
}

interface SaveHandleLike {
  name: string
  createWritable(): Promise<WritableLike>
}

type SaveFilePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<SaveHandleLike>

export interface SaveTarget {
  /** Para a mensagem final ("Backup salvo: ..."). */
  readonly description: string
  save(blob: Blob): Promise<void>
}

/**
 * Pergunta onde salvar ANTES de montar o backup: o seletor do Chrome/Edge só abre logo depois do
 * clique (e com ele dá para salvar direto no pendrive). Sem seletor, vira download comum.
 * `null` = o operador cancelou.
 */
export async function chooseSaveTarget(fileName: string): Promise<SaveTarget | null> {
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (picker) {
    try {
      const handle = await picker.call(window, {
        suggestedName: fileName,
        types: [{ description: 'Cópia de segurança do StageCue', accept: { 'application/zip': ['.zip'] } }],
      })
      return { description: handle.name, save: (blob) => writeToHandle(handle, blob) }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null
      // Seletor indisponível neste momento: segue com o download comum.
    }
  }
  return {
    description: `${fileName} (pasta de downloads)`,
    save: async (blob) => downloadBlob(blob, fileName),
  }
}

async function writeToHandle(handle: SaveHandleLike, blob: Blob): Promise<void> {
  const writable = await handle.createWritable()
  try {
    await writable.write(blob)
    await writable.close()
  } catch (err) {
    await writable.abort().catch(() => undefined)
    throw err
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
