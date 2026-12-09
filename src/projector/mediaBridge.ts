import { newId } from '../lib/ids'

// Vídeos do telão: o app de Windows (desktop/Projector/MediaBridge.cs) copia cada vídeo para a pasta
// "midia" dele e a serve em MEDIA_ORIGIN. A página manda o arquivo junto da mensagem
// (postMessageWithAdditionalObjects) e recebe progresso, fim ou erro. No navegador não há telão.
// O prefixo "stagecue:projector:" é interno: o MainForm.cs espera exatamente estes textos.

interface WebViewChannel {
  postMessage(message: unknown): void
  postMessageWithAdditionalObjects?(message: unknown, objects: unknown[]): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
}

const channel = (): WebViewChannel | undefined =>
  (globalThis as unknown as { chrome?: { webview?: WebViewChannel } }).chrome?.webview

/** Endereço da pasta "midia" no app (o vídeo usa crossOrigin = 'anonymous' para o som passar pelo Web Audio). */
export const MEDIA_ORIGIN = 'https://midia.stagecue.example/'

/** Extensões de vídeo aceitas no telão (as mesmas que o app confere). */
const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm']

const NOT_IN_APP = 'O telão só funciona no app do GoStage para Windows.'
const NOT_VIDEO = 'Este arquivo não é um vídeo aceito. Use MP4, M4V, MOV ou WebM.'

export interface MediaBridgeDeps {
  post(message: unknown): void
  postWithFile(message: unknown, file: File): void
  /** Ouve as mensagens do app; devolve o cancelamento. */
  listen(handler: (data: unknown) => void): () => void
}

function defaultDeps(): MediaBridgeDeps | undefined {
  const webview = channel()
  if (!webview) return undefined
  return {
    post: (m) => webview.postMessage(m),
    postWithFile: (m, file) => {
      if (!webview.postMessageWithAdditionalObjects) throw new Error(NOT_IN_APP)
      webview.postMessageWithAdditionalObjects(m, [file])
    },
    listen: (handler) => {
      const listener = (e: MessageEvent<unknown>): void => handler(e.data)
      webview.addEventListener('message', listener)
      return () => webview.removeEventListener('message', listener)
    },
  }
}

const asMessage = (data: unknown): Record<string, unknown> | null =>
  typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null

/** Endereço do vídeo da pasta "midia". */
export const mediaUrl = (fileName: string): string => MEDIA_ORIGIN + encodeURIComponent(fileName)

/** Extensão de vídeo aceita do nome (minúscula, com o ponto), ou null. */
function videoExtension(name: string): string | null {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  const ext = name.slice(dot).toLowerCase()
  return VIDEO_EXTENSIONS.includes(ext) ? ext : null
}

/**
 * Copia o vídeo para a pasta "midia" do app com um nome novo (id + extensão). `onProgress` recebe de 0 a 1.
 * Rejeita com o motivo dado pelo app (ex.: "Sem espaço no disco: faltam 120 MB.").
 */
export function importVideoFile(
  file: File,
  onProgress?: (fraction: number) => void,
  deps: MediaBridgeDeps | undefined = defaultDeps(),
): Promise<{ fileName: string; size: number }> {
  if (!deps) return Promise.reject(new Error(NOT_IN_APP))
  const ext = videoExtension(file.name)
  if (!ext) return Promise.reject(new Error(NOT_VIDEO))
  const id = newId()
  const fileName = `${newId()}${ext}`
  return new Promise((resolve, reject) => {
    const stop = deps.listen((data) => {
      const m = asMessage(data)
      if (!m || m.id !== id) return
      if (m.type === 'stagecue:projector:import-progress') {
        if (typeof m.fraction === 'number') onProgress?.(m.fraction)
      } else if (m.type === 'stagecue:projector:import-done') {
        stop()
        resolve({ fileName, size: typeof m.size === 'number' ? m.size : file.size })
      } else if (m.type === 'stagecue:projector:import-error') {
        stop()
        reject(new Error(typeof m.message === 'string' ? m.message : 'Não foi possível copiar o vídeo.'))
      }
    })
    try {
      deps.postWithFile({ type: 'stagecue:projector:import', id, fileName }, file)
    } catch (e) {
      stop()
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

/** Vídeos que estão na pasta "midia" deste computador. Fora do app: nenhum. */
export function listMediaFiles(deps: MediaBridgeDeps | undefined = defaultDeps()): Promise<Set<string>> {
  if (!deps) return Promise.resolve(new Set())
  return new Promise((resolve) => {
    const stop = deps.listen((data) => {
      const m = asMessage(data)
      if (!m || m.type !== 'stagecue:projector:media') return
      stop()
      const files = Array.isArray(m.files) ? m.files.filter((f): f is string => typeof f === 'string') : []
      resolve(new Set(files))
    })
    deps.post({ type: 'stagecue:projector:media-list' })
  })
}

/**
 * Pede ao app que apague os vídeos que nenhum evento usa. `keep` precisa ter todos os vídeos de todos os
 * eventos: o que não estiver nele (e tiver mais de 2 min) sai da pasta.
 */
export function requestMediaCleanup(keep: Iterable<string>, deps: MediaBridgeDeps | undefined = defaultDeps()): void {
  deps?.post({ type: 'stagecue:projector:cleanup', keep: [...keep] })
}
