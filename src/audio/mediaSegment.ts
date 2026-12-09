const HAVE_METADATA = 1
const HAVE_FUTURE_DATA = 3

/** Um <audio> (ou <video> do telão) ligado ao grafo: elemento → MediaElementSource → gain → destino. */
export interface MediaSegment {
  readonly el: HTMLMediaElement
  readonly source: MediaElementAudioSourceNode
  readonly gain: GainNode
  /** 'loop' = pré-carregado para o próximo giro do loop ou a próxima volta do trecho (falha nele não é fatal). */
  role: 'main' | 'loop'
  disposed: boolean
  /** Listener de erro instalado depois de aberto. Sai ao fechar: o Chrome retém o <audio> ligado
   *  ao AudioContext, e o listener prenderia junto o canal inteiro (deck, ganhos, closures). */
  errorListener: (() => void) | null
}

export interface OpenSegmentOptions {
  ctx: AudioContext
  url: string
  destination: AudioNode
  /** Posição inicial (s). */
  at: number
  initialGain: number
  role: MediaSegment['role']
  timeoutMs: number
  /** Vídeo do telão (pasta "midia" do app): abre num <video> em vez de <audio>. */
  video?: boolean
  /** Erro de mídia depois de aberto (ex.: falha de decodificação no meio da faixa). */
  onError: (segment: MediaSegment) => void
}

/**
 * Cria um segmento e espera ficar pronto na posição `at` (metadata + seek + dados).
 * Cada chamada cria um <audio> novo: um elemento só aceita um MediaElementSource na vida.
 * Se falhar, o segmento já sai fechado (o chamador só libera o que ele mesmo adquiriu).
 */
export async function openMediaSegment(opts: OpenSegmentOptions): Promise<MediaSegment> {
  const el = opts.video ? createVideoElement() : new Audio()
  el.preload = 'auto'
  const source = opts.ctx.createMediaElementSource(el)
  const gain = new GainNode(opts.ctx, { gain: opts.initialGain })
  source.connect(gain)
  gain.connect(opts.destination)
  const segment: MediaSegment = { el, source, gain, role: opts.role, disposed: false, errorListener: null }
  el.src = opts.url
  try {
    await waitUntilReady(el, opts.at, opts.timeoutMs)
  } catch (err) {
    closeMediaSegment(segment)
    throw err
  }
  // Só depois de aberto: erros durante a abertura já viram rejeição acima.
  const onError = (): void => {
    if (!segment.disposed) opts.onError(segment)
  }
  segment.errorListener = onError
  el.addEventListener('error', onError)
  return segment
}

/**
 * O <video> do telão: o som também passa pelo grafo. A pasta "midia" é outra origem, então
 * `crossOrigin` vem antes do `src` (senão o MediaElementSource só entrega silêncio).
 */
function createVideoElement(): HTMLVideoElement {
  const el = document.createElement('video')
  el.crossOrigin = 'anonymous'
  el.playsInline = true
  el.muted = false
  return el
}

/** Para e desliga o segmento, liberando o decodificador. `false` se já estava fechado. */
export function closeMediaSegment(segment: MediaSegment): boolean {
  if (segment.disposed) return false
  segment.disposed = true
  if (segment.errorListener) {
    segment.el.removeEventListener('error', segment.errorListener)
    segment.errorListener = null
  }
  segment.el.pause()
  segment.el.removeAttribute('src')
  segment.el.load()
  segment.source.disconnect()
  segment.gain.disconnect()
  return true
}

export function describeMediaError(error: MediaError | null, video = false): string {
  const noun = video ? 'vídeo' : 'áudio'
  switch (error?.code) {
    case 1:
      return `Carregamento do ${noun} interrompido`
    case 2:
      return `Erro de leitura do arquivo de ${noun}`
    case 3:
      return `Falha ao decodificar o ${noun} (arquivo corrompido?)`
    case 4:
      return `Formato de ${noun} não suportado pelo navegador`
    default:
      return `Erro desconhecido no ${noun}`
  }
}

/** O elemento toca um vídeo (linha de vídeo do telão), não um áudio. */
export const isVideoElement = (el: HTMLMediaElement): boolean => el.tagName === 'VIDEO'

function waitForEvent(el: HTMLMediaElement, type: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      el.removeEventListener(type, onOk)
      el.removeEventListener('error', onError)
    }
    const onOk = (): void => {
      cleanup()
      resolve()
    }
    const onError = (): void => {
      cleanup()
      reject(new Error(describeMediaError(el.error, isVideoElement(el))))
    }
    el.addEventListener(type, onOk)
    el.addEventListener('error', onError)
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Tempo esgotado carregando o ${isVideoElement(el) ? 'vídeo' : 'áudio'}`))
    }, timeoutMs)
  })
}

/** Espera metadata, posiciona em `at` e espera dados suficientes para tocar. */
async function waitUntilReady(el: HTMLMediaElement, at: number, timeoutMs: number): Promise<void> {
  if (el.readyState < HAVE_METADATA) await waitForEvent(el, 'loadedmetadata', timeoutMs)
  if (at > 0.001) {
    const seeked = waitForEvent(el, 'seeked', timeoutMs)
    el.currentTime = at
    await seeked
  }
  if (el.readyState < HAVE_FUTURE_DATA) await waitForEvent(el, 'canplay', timeoutMs)
}
