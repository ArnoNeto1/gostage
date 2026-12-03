import { AudioEngine } from '../audio/AudioEngine'
import { padSizeProblem } from '../audio/decisions'
import type { AssetMeta, AssetRecord } from '../domain/types'
import { MAX_AUDIO_FILE_BYTES, guessAudioMime, isAcceptedAudioFile } from '../domain/validation'
import { newId } from '../lib/ids'
import { getAsset, putAsset, toAssetMeta } from '../persistence/assetRepo'
import { useProjectStore } from '../store/projectStore'

export class AssetImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AssetImportError'
  }
}

/** Duração pelo metadata (sem decodificar o arquivo inteiro). 0 se o navegador não souber. */
export function probeDuration(blob: Blob, timeoutMs = 15000): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const el = new Audio()
    el.preload = 'metadata'
    let settled = false
    const finish = (err: Error | null, value = 0): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      el.onloadedmetadata = null
      el.ondurationchange = null
      el.onerror = null
      el.removeAttribute('src')
      el.load()
      URL.revokeObjectURL(url)
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error('Tempo esgotado lendo o arquivo')), timeoutMs)
    el.onerror = () => finish(new Error('O navegador não conseguiu abrir este áudio'))
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        finish(null, el.duration)
        return
      }
      // Alguns arquivos (ex.: WebM gravado) informam duração infinita: buscar o fim revela a real.
      el.ondurationchange = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) finish(null, el.duration)
      }
      el.currentTime = Number.MAX_SAFE_INTEGER
      setTimeout(() => finish(null, Number.isFinite(el.duration) ? el.duration : 0), 3000)
    }
    el.src = url
  })
}

/**
 * Importa um arquivo para o evento aberto: valida → duração → IndexedDB → motor → store. Para efeito
 * (`asPad`), recusa antes de gravar o que seria longo demais para decodificar inteiro.
 */
export async function importAudioFile(file: File, options: { asPad?: boolean } = {}): Promise<AssetMeta> {
  const project = useProjectStore.getState().project
  if (!project) throw new AssetImportError('Nenhum evento aberto')
  if (!isAcceptedAudioFile(file)) {
    throw new AssetImportError(`"${file.name}" não é um formato de áudio aceito (MP3, WAV, OGG, M4A...)`)
  }
  if (file.size === 0) throw new AssetImportError(`"${file.name}" está vazio`)
  if (file.size > MAX_AUDIO_FILE_BYTES) throw new AssetImportError(`"${file.name}" passa de 1 GB`)

  let duration: number
  try {
    duration = await probeDuration(file)
  } catch {
    throw new AssetImportError(`"${file.name}": o navegador não conseguiu abrir este áudio`)
  }
  const padProblem = options.asPad ? padSizeProblem(duration, file.size) : null
  if (padProblem) throw new AssetImportError(`"${file.name}": ${padProblem}`)

  const record: AssetRecord = {
    id: newId(),
    projectId: project.id,
    name: file.name,
    mimeType: file.type || guessAudioMime(file.name),
    size: file.size,
    duration,
    createdAt: Date.now(),
    // Medido depois, em segundo plano (fila de medição), junto com a forma de onda: a importação
    // não espera por isso.
    loudness: null,
    waveform: null,
    blob: file,
  }
  await putAsset(record)
  // O motor toca a cópia gravada no IndexedDB, não o arquivo de origem: tirar o pendrive
  // depois de importar não pode derrubar a cue no meio do evento.
  const stored = await getAsset(record.id)
  if (useProjectStore.getState().project?.id !== project.id) {
    // Outro evento foi aberto no meio: o arquivo fica no evento de origem (e sai na limpeza de lá).
    throw new AssetImportError(`"${file.name}" não entrou: o evento foi trocado durante a importação`)
  }
  AudioEngine.get().registry.setBlob(record.id, stored?.blob ?? record.blob, duration)
  const meta = toAssetMeta(record)
  useProjectStore.getState().upsertAsset(meta)
  return meta
}

/** Importa e já decodifica para pad (pads tocam de AudioBuffer). */
export async function importPadAudio(file: File): Promise<AssetMeta> {
  const meta = await importAudioFile(file, { asPad: true })
  AudioEngine.get().preparePads([meta.id])
  return meta
}

/** Registra um áudio gerado pelo próprio app (sons de teste, demo). */
export function importGeneratedAudio(blob: Blob, name: string): Promise<AssetMeta> {
  return importAudioFile(new File([blob], name, { type: blob.type || guessAudioMime(name) }))
}
