import { newId } from '../lib/ids'
import {
  beatBufferBytes,
  beatCancelMessage,
  beatInputReadyMessage,
  beatInputView,
  beatOutputViews,
  beatStartMessage,
  isBeatChunks,
  readBeatBufferInfo,
  readBeatHostMessage,
} from './beatProtocol'
import { openJobChannel, type JobEvent, type JobProtocol, type SeparationHost } from './separationHost'

// Modelo de batidas (Beat This!) rodando no app de Windows, pela ponte de beatProtocol.ts: a página
// grava os trechos do espectrograma direto no buffer compartilhado e recebe as chances de batida e de
// tempo forte de cada quadro. Um pedido por vez no app; ele recusa enquanto a separação de voz roda.

/** Sem notícia do app por mais que isto, o pedido é dado como perdido (ms): até o buffer chegar… */
const BUFFER_TIMEOUT_MS = 10_000
/** …e entre um evento e outro (o app avisa a cada trecho, de menos de 1 s). */
const EVENT_TIMEOUT_MS = 30_000

const PROTOCOL: JobProtocol = { readMessage: readBeatHostMessage, readBuffer: readBeatBufferInfo }

/** Que tipo de erro do app é (os dois ausentes = erro comum). */
export interface BeatHostErrorKind {
  /** O modelo falta ou está danificado, ou o motor de IA não carrega: não adianta tentar de novo nesta sessão. */
  fatal?: boolean
  /** Recusa passageira: outra análise ainda rodando (ou parando) ou a separação ocupada. Tentar de novo depois. */
  busy?: boolean
}

/** Erro do app na análise das batidas, com a frase dele. */
export class BeatHostError extends Error {
  readonly fatal: boolean
  readonly busy: boolean

  constructor(message: string, { fatal = false, busy = false }: BeatHostErrorKind = {}) {
    super(message)
    this.name = 'BeatHostError'
    this.fatal = fatal
    this.busy = busy
  }
}

/**
 * Roda o modelo em `chunks` trechos (1 a 64). `fill` grava as entradas (trecho, quadro, 128 faixas)
 * direto no buffer compartilhado; a resposta são cópias das saídas (logits), trechos·1500 cada. Erro
 * do app = `BeatHostError`; app calado = `HostSilentError`; abortar avisa o app e rejeita com o motivo.
 */
export type BeatModelRunner = (
  chunks: number,
  fill: (input: Float32Array) => void,
  signal: AbortSignal,
) => Promise<{ beat: Float32Array; downbeat: Float32Array }>

export function createBeatModelRunner(host: SeparationHost): BeatModelRunner {
  return (chunks, fill, signal) => runBeatModel(host, chunks, fill, signal)
}

/** O app encerrou o pedido sem resultado (erro ou cancelado): o erro que a página recebe. */
function appFailure(event: Extract<JobEvent, { kind: 'error' | 'canceled' }>): BeatHostError {
  return event.kind === 'error'
    ? new BeatHostError(event.message, { fatal: event.fatal === true, busy: event.busy === true })
    : new BeatHostError('O app interrompeu a análise das batidas.')
}

async function runBeatModel(
  host: SeparationHost,
  chunks: number,
  fill: (input: Float32Array) => void,
  signal: AbortSignal,
): Promise<{ beat: Float32Array; downbeat: Float32Array }> {
  if (!isBeatChunks(chunks)) throw new RangeError('número de trechos inválido')
  signal.throwIfAborted()
  const id = newId()
  const channel = openJobChannel(host, id, PROTOCOL)
  let buffer: ArrayBuffer | null = null
  /** O app tem este pedido aberto (ainda não mandou o fim, o erro ou o cancelado dele). */
  let open = false
  try {
    host.post(beatStartMessage(id, chunks))
    open = true
    const offer = await channel.next(signal, BUFFER_TIMEOUT_MS)
    if (offer.kind === 'error' || offer.kind === 'canceled') {
      open = false
      throw appFailure(offer)
    }
    if (offer.kind !== 'buffer') throw new BeatHostError('O app não aceitou o pedido de análise das batidas.')
    buffer = offer.buffer
    if (offer.frames !== chunks || buffer.byteLength < beatBufferBytes(chunks)) {
      throw new BeatHostError('O app entregou um espaço de tamanho errado para as batidas.')
    }
    fill(beatInputView(buffer, chunks))
    signal.throwIfAborted()
    host.post(beatInputReadyMessage(id))
    for (;;) {
      const event = await channel.next(signal, EVENT_TIMEOUT_MS)
      if (event.kind === 'progress' || event.kind === 'buffer') continue // notícia: o prazo recomeça
      open = false
      if (event.kind !== 'done') throw appFailure(event)
      if (event.frames !== chunks) throw new BeatHostError('O app devolveu um número errado de trechos.')
      break
    }
    const { beat, downbeat } = beatOutputViews(buffer, chunks)
    return { beat: beat.slice(), downbeat: downbeat.slice() }
  } catch (err) {
    if (open) cancel(host, id) // o app para (ou ignora, se já terminou)
    throw signal.aborted ? signal.reason : err
  } finally {
    if (buffer) release(host, buffer)
    channel.close()
  }
}

function cancel(host: SeparationHost, id: string): void {
  try {
    host.post(beatCancelMessage(id))
  } catch {
    // App fechando: não há o que parar.
  }
}

/** Solta a parte da página no buffer (a memória sai quando o app também soltar a dele). */
function release(host: SeparationHost, buffer: ArrayBuffer): void {
  try {
    host.release(buffer)
  } catch (err) {
    console.warn('[GoStage] batidas: não foi possível soltar o buffer', err)
  }
}
