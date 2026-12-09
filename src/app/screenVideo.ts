import { AudioEngine } from '../audio/AudioEngine'
import { videoKey } from '../audio/mediaSource'
import type { VideoRef } from '../domain/types'
import { importVideoFile, mediaUrl } from '../projector/mediaBridge'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'

// Vídeos do telão vindos do PC: o app de Windows copia para a pasta "midia", a página lê a duração e entrega
// a URL ao motor. Serve à importação no roteiro, ao "Apontar arquivo" e ao vídeo em loop preso à música.

/** Quanto esperar a duração do vídeo copiado (ms). */
const PROBE_TIMEOUT_MS = 15_000

/** Partes que dependem do app e do navegador (os testes trocam). */
export interface ScreenVideoDeps {
  importVideo(file: File, onProgress?: (fraction: number) => void): Promise<{ fileName: string; size: number }>
  /** Duração (s) do vídeo na URL; 0 = desconhecida. Rejeita se o vídeo não abre. */
  probeDuration(url: string): Promise<number>
  register(key: string, url: string, duration: number): void
  url(fileName: string): string
}

/**
 * Lê a duração num `<video>` só com os metadados (crossOrigin antes do src: a pasta "midia" é outra origem).
 * Duração infinita ou ausente (WebM gravado ao vivo) = 0. Erro ou 15 s sem resposta = rejeita.
 */
export function probeVideoDuration(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<number> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('video')
    const done = (): void => {
      clearTimeout(timer)
      el.onloadedmetadata = null
      el.onerror = null
      el.removeAttribute('src')
      el.load()
    }
    const timer = setTimeout(() => {
      done()
      reject(new Error('o vídeo demorou demais para abrir'))
    }, timeoutMs)
    el.onloadedmetadata = () => {
      const d = el.duration
      done()
      resolve(Number.isFinite(d) && d > 0 ? d : 0)
    }
    el.onerror = () => {
      done()
      reject(new Error('o vídeo não abre neste computador (formato não suportado?)'))
    }
    el.crossOrigin = 'anonymous'
    el.preload = 'metadata'
    el.muted = true
    el.src = url
  })
}

const defaultDeps: ScreenVideoDeps = {
  importVideo: (file, onProgress) => importVideoFile(file, onProgress),
  probeDuration: (url) => probeVideoDuration(url),
  register: (key, url, duration) => AudioEngine.get().registry.setUrl(key, url, duration),
  url: mediaUrl,
}

/**
 * Copia o vídeo para a pasta "midia", lê a duração e o entrega ao motor. Rejeita com o motivo em português
 * (sem espaço no disco, fora do app, vídeo que não abre).
 */
export async function copyScreenVideo(
  file: File,
  onProgress?: (fraction: number) => void,
  deps: ScreenVideoDeps = defaultDeps,
): Promise<VideoRef> {
  const { fileName } = await deps.importVideo(file, onProgress)
  const url = deps.url(fileName)
  let duration: number
  try {
    duration = await deps.probeDuration(url)
  } catch (err) {
    throw new Error(`"${file.name}": ${err instanceof Error ? err.message : String(err)}.`)
  }
  deps.register(videoKey(fileName), url, duration)
  return { file: fileName, duration }
}

/** "Apontar arquivo" numa linha de vídeo que não está neste computador: copia de novo e troca o arquivo. */
export async function relinkCueVideo(cueId: string, file: File, deps: ScreenVideoDeps = defaultDeps): Promise<boolean> {
  try {
    const video = await copyScreenVideo(file, undefined, deps)
    useProjectStore.getState().updateCue(cueId, { video })
    return true
  } catch (err) {
    useUiStore.getState().pushToast('error', err instanceof Error ? err.message : String(err))
    return false
  }
}
