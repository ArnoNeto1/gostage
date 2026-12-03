import type { AssetLoudness } from '../domain/types'
import { sanitizeLoudness } from '../domain/validation'
import { MEASURE_MAX_BYTES, MEASURE_MAX_SECONDS } from './constants'
import { LoudnessMeter, type LoudnessReply, type LoudnessRequest, type LoudnessResult } from './loudness'
import LoudnessWorker from './loudness.worker?worker&inline'

/** Taxa da decodificação para medir: a da maioria das músicas (44,1 kHz), sem reamostrar. */
const DECODE_SAMPLE_RATE = 44100
/** Áudio enviado para a medição a cada vez (s). */
const CHUNK_SECONDS = 5
/** Worker que não responde a um trecho neste tempo é dado como quebrado (ms). */
const WORKER_TIMEOUT_MS = 20_000

type Channels = Float32Array<ArrayBuffer>[]

/** Para onde vão os trechos: o Web Worker ou, sem ele, a própria thread principal (cedendo a vez). */
interface ChunkSink {
  /** Mede um trecho e devolve os arrays para reuso. */
  push(channels: Channels): Promise<Channels>
  finish(): Promise<LoudnessResult>
  dispose(): void
}

type SinkFactory = (sampleRate: number, channelCount: number) => ChunkSink

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const inlineSink: SinkFactory = (sampleRate, channelCount) => {
  const meter = new LoudnessMeter(sampleRate, channelCount)
  return {
    async push(channels) {
      meter.push(channels)
      await yieldToUi() // um trecho por vez: a interface segue respondendo entre eles
      return channels
    },
    finish: () => Promise.resolve(meter.result()),
    dispose: () => undefined,
  }
}

const workerSink: SinkFactory = (sampleRate, channelCount) => {
  const worker = new LoudnessWorker()
  let broken: Error | null = null
  let pending: { resolve(reply: LoudnessReply): void; reject(err: Error): void; timer: ReturnType<typeof setTimeout> } | null = null
  const settle = (): typeof pending => {
    const current = pending
    pending = null
    if (current) clearTimeout(current.timer)
    return current
  }
  const fail = (err: Error): void => {
    broken ??= err
    settle()?.reject(err)
  }
  worker.onmessage = (event: MessageEvent<LoudnessReply>) => settle()?.resolve(event.data)
  worker.onerror = (event) => {
    event.preventDefault()
    fail(new Error(event.message || 'o worker da medição falhou'))
  }
  worker.onmessageerror = () => fail(new Error('mensagem ilegível do worker da medição'))
  const request = (message: LoudnessRequest, transfer: Transferable[] = []): Promise<LoudnessReply> => {
    if (broken) return Promise.reject(broken)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('o worker da medição não respondeu')), WORKER_TIMEOUT_MS)
      pending = { resolve, reject, timer }
      worker.postMessage(message, transfer)
    })
  }
  worker.postMessage({ type: 'start', sampleRate, channelCount } satisfies LoudnessRequest)
  return {
    async push(channels) {
      const reply = await request({ type: 'chunk', channels }, channels.map((channel) => channel.buffer))
      if (reply.type !== 'chunk') throw new Error('resposta inesperada do worker da medição')
      return reply.channels
    },
    async finish() {
      const reply = await request({ type: 'finish' })
      if (reply.type !== 'result') throw new Error('resposta inesperada do worker da medição')
      return reply.result
    },
    dispose() {
      fail(new Error('medição encerrada'))
      worker.terminate()
    },
  }
}

/** Manda o áudio decodificado, trecho a trecho, para a medição. Desiste no próximo trecho se `signal` abortar. */
async function measureBuffer(buffer: AudioBuffer, signal: AbortSignal, createSink: SinkFactory): Promise<LoudnessResult> {
  const chunk = Math.max(1, Math.round(buffer.sampleRate * CHUNK_SECONDS))
  const sink = createSink(buffer.sampleRate, buffer.numberOfChannels)
  try {
    let arrays: Channels = Array.from({ length: buffer.numberOfChannels }, () => new Float32Array(chunk))
    for (let start = 0; start < buffer.length; start += chunk) {
      signal.throwIfAborted()
      const frames = Math.min(chunk, buffer.length - start)
      if (frames < arrays[0].length) arrays = arrays.map(() => new Float32Array(frames)) // último trecho
      arrays.forEach((array, channel) => buffer.copyFromChannel(array, channel, start))
      arrays = await sink.push(arrays)
    }
    signal.throwIfAborted()
    return await sink.finish()
  } finally {
    sink.dispose()
  }
}

/** Resultado da medição → o que fica guardado com o áudio (duas casas decimais bastam). */
function toAssetLoudness({ lufs, peakDb }: LoudnessResult): AssetLoudness {
  if (lufs === null || peakDb === null) return { status: 'silent' }
  const value = sanitizeLoudness({ status: 'measured', lufs: Math.round(lufs * 100) / 100, peak: Math.round(peakDb * 100) / 100 })
  if (!value) throw new Error('medição fora da faixa esperada (amostras inválidas no arquivo?)')
  return value
}

let workerUsable = typeof Worker === 'function'
/** Contexto só para decodificar (nunca renderiza nem abre a placa de som): um para a sessão toda. */
let decoder: OfflineAudioContext | null = null

/**
 * Mede o volume de um áudio (ITU-R BS.1770-4): decodifica num OfflineAudioContext próprio (nunca o
 * do evento, e sem abrir a placa de som) e faz a conta num Web Worker — sem ele, na thread
 * principal, em partes. Áudio longo demais nem é decodificado. `signal` abandona a medição no
 * próximo trecho. O áudio decodificado só existe dentro desta função: sai da memória ao terminar.
 */
export async function analyzeLoudness(blob: Blob, duration: number, signal: AbortSignal): Promise<AssetLoudness> {
  if (duration > MEASURE_MAX_SECONDS || blob.size > MEASURE_MAX_BYTES) return { status: 'tooLong' }
  decoder ??= new OfflineAudioContext({ numberOfChannels: 1, length: 1, sampleRate: DECODE_SAMPLE_RATE })
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer())
  signal.throwIfAborted()
  if (decoded.duration > MEASURE_MAX_SECONDS) return { status: 'tooLong' }
  let result: LoudnessResult | null = null
  if (workerUsable) {
    try {
      result = await measureBuffer(decoded, signal, workerSink)
    } catch (err) {
      if (signal.aborted) throw err
      // Worker bloqueado ou com falha: daqui em diante a conta é feita na thread principal.
      console.warn('[StageCue] medição de volume: sem worker, medindo na thread principal', err)
      workerUsable = false
    }
  }
  return toAssetLoudness(result ?? (await measureBuffer(decoded, signal, inlineSink)))
}
