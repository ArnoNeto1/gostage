import { readBeatBufferInfo } from './beatProtocol'
import { readBufferInfo, readHostMessage, type BufferInfo, type HostMessage } from './separationProtocol'

/** Buffer compartilhado entregue pelo app (evento "sharedbufferreceived" do WebView2). */
export interface SharedBufferEvent {
  additionalData: unknown
  getBuffer(): ArrayBuffer
}

/**
 * Canal com o app de Windows: mensagens e buffers compartilhados (trocado nos testes). Quem ouve os
 * buffers devolve `true` se cuidou dele; buffer da separação ou das batidas que ninguém pegou é solto
 * na hora.
 */
export interface SeparationHost {
  post(message: object): void
  onMessage(listener: (data: unknown) => void): () => void
  onBuffer(listener: (event: SharedBufferEvent) => boolean): () => void
  /** Solta a parte da página no buffer (a memória sai quando o app também soltar a dele). */
  release(buffer: ArrayBuffer): void
}

interface WebViewWithBuffers {
  postMessage(message: unknown): void
  addEventListener(type: string, listener: (event: never) => void): void
  removeEventListener(type: string, listener: (event: never) => void): void
  releaseBuffer(buffer: ArrayBuffer): void
}

let desktopHost: SeparationHost | null | undefined

const currentWebView = (): WebViewWithBuffers | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as unknown as { chrome?: { webview?: WebViewWithBuffers } }).chrome?.webview

/** Buffer de um pedido da página ao app: separação de voz ou análise das batidas. */
const isJobBuffer = (data: unknown): boolean => readBufferInfo(data) !== null || readBeatBufferInfo(data) !== null

/**
 * Dentro do app de Windows (WebView2), com ou sem buffers compartilhados. Com um WebView2 Runtime
 * antigo (antes do 1.0.1661) o app abre, mas a separação não roda: `desktopSeparationHost()` é `null`.
 */
export const insideDesktopApp = (): boolean => currentWebView() !== undefined

/** O canal do WebView2 do app de Windows (um só); `null` no navegador ou num WebView2 sem buffers compartilhados. */
export function desktopSeparationHost(): SeparationHost | null {
  if (desktopHost !== undefined) return desktopHost
  const webview = currentWebView()
  if (!webview || typeof webview.releaseBuffer !== 'function') {
    desktopHost = null
    return null
  }
  const bufferListeners = new Set<(event: SharedBufferEvent) => boolean>()
  webview.addEventListener('sharedbufferreceived', ((event: SharedBufferEvent) => {
    const taken = [...bufferListeners].some((listener) => listener(event))
    // Buffer de uma separação ou análise que já acabou (cancelada antes de ele chegar): solta já.
    if (!taken && isJobBuffer(event.additionalData)) webview.releaseBuffer(event.getBuffer())
  }) as (event: never) => void)
  desktopHost = {
    post: (message) => webview.postMessage(message),
    onMessage: (listener) => {
      const handler = ((event: MessageEvent<unknown>) => listener(event.data)) as (event: never) => void
      webview.addEventListener('message', handler)
      return () => webview.removeEventListener('message', handler)
    },
    onBuffer: (listener) => {
      bufferListeners.add(listener)
      return () => bufferListeners.delete(listener)
    },
    release: (buffer) => webview.releaseBuffer(buffer),
  }
  return desktopHost
}

/** Como ler as mensagens e os buffers de um tipo de pedido (separação de voz ou análise das batidas). */
export interface JobProtocol {
  readMessage(data: unknown): HostMessage | null
  readBuffer(data: unknown): BufferInfo | null
}

/** O da separação de voz: o padrão do canal. */
const separationProtocol: JobProtocol = { readMessage: readHostMessage, readBuffer: readBufferInfo }

/** O que o app mandou para um pedido, na ordem: o buffer, o progresso e o fim. */
export type JobEvent = HostMessage | { kind: 'buffer'; id: string; frames: number; buffer: ArrayBuffer }

/** O app parou de responder no meio de um pedido (nem progresso, nem fim). */
export class HostSilentError extends Error {
  constructor() {
    super('O app parou de responder.')
    this.name = 'HostSilentError'
  }
}

/** A conversa de um pedido com o app: só os eventos dele, um por vez. */
export interface JobChannel {
  /** Próximo evento. Rejeita se `signal` abortar ou se nada chegar em `timeoutMs`. */
  next(signal: AbortSignal, timeoutMs: number): Promise<JobEvent>
  /** Para de ouvir; o buffer que sobrou na fila é solto na hora. */
  close(): void
}

/** Canal de um pedido; `protocol` diz como ler as mensagens e os buffers dele (padrão: os da separação). */
export function openJobChannel(host: SeparationHost, id: string, protocol: JobProtocol = separationProtocol): JobChannel {
  const queue: JobEvent[] = []
  let wake: (() => void) | null = null
  let received = false
  const push = (event: JobEvent): void => {
    queue.push(event)
    wake?.()
  }
  const offMessage = host.onMessage((data) => {
    const message = protocol.readMessage(data)
    if (message?.id === id) push(message)
  })
  const offBuffer = host.onBuffer((event) => {
    const info = protocol.readBuffer(event.additionalData)
    if (!info || info.id !== id) return false // de outro pedido: quem cuida é o canal dele (ou ninguém)
    const buffer = event.getBuffer()
    if (received) host.release(buffer) // repetido: só o primeiro vale
    else push({ kind: 'buffer', id, frames: info.frames, buffer })
    received = true
    return true
  })
  let closed = false

  return {
    next(signal, timeoutMs) {
      return new Promise<JobEvent>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | null = null
        const finish = (): void => {
          wake = null
          if (timer !== null) clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
        }
        const onAbort = (): void => {
          finish()
          reject(signal.reason)
        }
        const check = (): void => {
          const event = queue.shift()
          if (!event) return
          finish()
          resolve(event)
        }
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        signal.addEventListener('abort', onAbort)
        timer = setTimeout(() => {
          finish()
          reject(new HostSilentError())
        }, timeoutMs)
        wake = check
        check()
      })
    },
    close() {
      if (closed) return
      closed = true
      offMessage()
      offBuffer()
      for (const event of queue.splice(0)) if (event.kind === 'buffer') host.release(event.buffer)
    },
  }
}
