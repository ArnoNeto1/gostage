import JSZip from 'jszip'
import type { AssetRecord, Project } from '../domain/types'
import { MAX_AUDIO_FILE_BYTES } from '../domain/validation'
import { listProjects, saveProjectWithAssets } from '../persistence/projectRepo'
import type { BackupProgress } from './exportZip'
import { BackupError, MANIFEST_PATH, MAX_BACKUP_BYTES, parseManifest, remapForImport } from './format'

export interface ImportResult {
  project: Project
  /** Áudios gravados. */
  audioCount: number
  /** Cues e pads que ficaram sem áudio (arquivo ausente no backup). */
  missingAudio: number
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

async function openZip(file: Blob): Promise<JSZip> {
  try {
    // checkCRC32: arquivo danificado na cópia (pendrive, download pela metade) é recusado inteiro,
    // em vez de entrar com um áudio quebrado que só apareceria na hora do evento.
    return await JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32: true })
  } catch (err) {
    if (/crc32/i.test(errorText(err))) {
      throw new BackupError('A cópia de segurança está corrompida (algum arquivo se danificou ao copiar). Copie-a de novo e tente outra vez.')
    }
    throw new BackupError('Não foi possível abrir: o arquivo não é um .zip ou está incompleto.')
  }
}

/** Manifesto na raiz ou dentro de uma única pasta (backup descompactado e zipado de novo). */
function findManifest(zip: JSZip): { entry: JSZip.JSZipObject; prefix: string } | null {
  const direct = zip.file(MANIFEST_PATH)
  if (direct) return { entry: direct, prefix: '' }
  // MANIFEST_PATH (stagecue.json, interno do formato) dentro de uma pasta.
  const nested = zip.file(/^[^/]+\/stagecue\.json$/)
  if (nested.length !== 1) return null
  return { entry: nested[0], prefix: nested[0].name.slice(0, -MANIFEST_PATH.length) }
}

/**
 * Importa um backup como evento NOVO (ids novos; nada que já existe é tocado). Tudo é validado
 * antes e gravado numa transação só (evento, áudios e volume medido): ou o evento entra completo,
 * ou nada é gravado.
 */
export async function importProjectZip(file: Blob, onProgress?: BackupProgress): Promise<ImportResult> {
  if (file.size === 0) throw new BackupError('O arquivo está vazio.')
  if (file.size > MAX_BACKUP_BYTES) throw new BackupError('O arquivo passa de 2 GB: grande demais para importar.')

  onProgress?.('Abrindo a cópia…')
  const zip = await openZip(file)
  const found = findManifest(zip)
  if (!found) throw new BackupError('Este arquivo não é uma cópia de segurança do GoStage.')
  let raw: unknown
  try {
    raw = JSON.parse(await found.entry.async('string'))
  } catch {
    throw new BackupError('O índice da cópia de segurança está danificado.')
  }
  const parsed = parseManifest(raw)
  if (!parsed.ok) throw new BackupError(parsed.error)
  const { manifest } = parsed

  const existingNames = (await listProjects()).map((p) => p.name)
  const { project, assetIdMap } = remapForImport(manifest.project, manifest.assets, existingNames)

  const records: AssetRecord[] = []
  const now = Date.now()
  for (const [index, entry] of manifest.assets.entries()) {
    onProgress?.(`Lendo áudio ${index + 1} de ${manifest.assets.length}…`)
    const zipped = zip.file(found.prefix + entry.path)
    const id = assetIdMap.get(entry.id)
    if (!zipped || !id) continue
    const data = await zipped.async('arraybuffer')
    if (data.byteLength === 0 || data.byteLength > MAX_AUDIO_FILE_BYTES) continue
    records.push({
      id,
      projectId: project.id,
      name: entry.name,
      mimeType: entry.mimeType,
      size: data.byteLength,
      duration: entry.duration,
      // O volume medido do manifesto vai para a store da análise (importar não mede de novo). A forma
      // de onda e o ritmo não vêm na cópia: a fila de medição calcula de novo.
      loudness: entry.loudness,
      waveform: null,
      rhythm: null,
      createdAt: now,
      blob: new Blob([data], { type: entry.mimeType }),
    })
  }

  // Áudio que não veio no zip: a cue/pad fica "sem áudio" (visível na lista), o resto do evento entra.
  const present = new Set(records.map((r) => r.id))
  let missingAudio = 0
  const detach = <T extends { assetId: string | null }>(item: T): T => {
    if (item.assetId === null || present.has(item.assetId)) return item
    missingAudio += 1
    return { ...item, assetId: null }
  }
  const finalProject: Project = { ...project, cues: project.cues.map(detach), pads: project.pads.map(detach) }

  onProgress?.('Gravando no computador…')
  try {
    await saveProjectWithAssets(finalProject, records)
  } catch (err) {
    throw new BackupError(`Não foi possível gravar o evento importado (${errorText(err)}). Confira o espaço livre no disco.`)
  }
  return { project: finalProject, audioCount: records.length, missingAudio }
}
