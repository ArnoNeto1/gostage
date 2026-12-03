import type { AssetAnalysis, AssetLoudness, AssetWaveform } from '../domain/types'
import { sanitizeLoudness } from '../domain/validation'
import { MEASURE_MAX_BYTES, MEASURE_MAX_SECONDS } from './constants'
import { LoudnessMeter, type LoudnessReply, type LoudnessRequest, type LoudnessResult } from './loudness'
import LoudnessWorker from './loudness.worker?worker&inline'
import { WaveformBuilder } from './waveformBuilder'

/** Taxa da decodificação para medir: a da maioria das músicas (44,1 kHz), sem reamostrar. */
const DECODE_SAMPLE_RATE = 44100
/** Áudio enviado para a medição a cada vez (s). */
const CHUNK_SECONDS = 5
/** Worker que não responde a um trecho neste tempo é dado como quebrado (ms). */
const WORKER_TIMEOUT_MS = 20_000

type Channels = Float32Array<ArrayBuffer>[]

/** O que sai da passada pelo áudio: a medição de volume e a forma de onda. */
interface Measured {
  loudness: LoudnessResult
  waveform: AssetWaveform | null
}

/** Para onde vão os trechos: o Web Worker ou, sem ele, a própria thread principal (cedendo a vez). */
interface ChunkSink {
  /** Mede um trecho e devolve os arrays para reuso. */
  push(channels: Channels): Promise<Channels>
  finish(): Promise<Measured>
  dispose(): void
}

type SinkFactory = (sampleRate: number, channelCount: number, frames: number) => ChunkSink

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const inlineSink: SinkFactory = (sampleRate, channelCount, frames) => {
  const meter = new LoudnessMeter(sampleRate, channelCount)
  const shape = new WaveformBuilder(sampleRate, channelCount, frames)
  return {
    async push(channels) {
      meter.push(channels)
      shape.push(channels)
      await yieldToUi() // um trecho por vez: a interface segue respondendo entre eles
      return channels
    },
    finish: () => Promise.resolve({ loudness: meter.result(), waveform: shape.result() }),
    dispose: () => undefined,
  }
}

const workerSink: SinkFactory = (sampleRate, channelCount, frames) => {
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
  worker.postMessage({ type: 'start', sampleRate, channelCount, frames } satisfies LoudnessRequest)
  return {
    async push(channels) {
      const reply = await request({ type: 'chunk', channels }, channels.map((channel) => channel.buffer))
      if (reply.type !== 'chunk') throw new Error('resposta inesperada do worker da medição')
      return reply.channels
    },
    async finish() {
      const reply = await request({ type: 'finish' })
      if (reply.type !== 'result') throw new Error('resposta inesperada do worker da medição')
      return { loudness: reply.result, waveform: reply.waveform }
    },
    dispose() {
      fail(new Error('medição encerrada'))
      worker.terminate()
    },
  }
}

/** Manda o áudio decodificado, trecho a trecho, para a medição. Desiste no próximo trecho se `signal` abortar. */
async function measureBuffer(buffer: AudioBuffer, signal: AbortSignal, createSink: SinkFactory): Promise<Measured> {
  const chunk = Math.max(1, Math.round(buffer.sampleRate * CHUNK_SECONDS))
  const sink = createSink(buffer.sampleRate, buffer.numberOfChannels, buffer.length)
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

/** Resultado de quem não é medido: sem volume medido e sem forma de onda (toca sem ajuste). */
export const TOO_LONG: AssetAnalysis = { loudness: { status: 'tooLong' }, waveform: null }

/**
 * Dá para decodificar inteiro sem risco? Só com a duração conhecida e dentro dos limites. Duração
 * ausente, 0 ou não finita conta como longa demais: o arquivo inteiro seria decodificado sem limite
 * (horas de áudio viram GB de memória e derrubam a página), e a decodificação não tem como parar.
 */
export function withinMeasureLimits(duration: number, bytes: number): boolean {
  return Number.isFinite(duration) && duration > 0 && duration <= MEASURE_MAX_SECONDS && bytes <= MEASURE_MAX_BYTES
}

let workerUsable = typeof Worker === 'function'
/** Contexto só para decodificar (nunca renderiza nem abre a placa de som): um para a sessão toda. */
let decoder: OfflineAudioContext | null = null

/**
 * Analisa um áudio: mede o volume (ITU-R BS.1770-4) e calcula a forma de onda do editor na MESMA
 * decodificação. Decodifica num OfflineAudioContext próprio (nunca o do evento, e sem abrir a placa
 * de som) e faz as contas num Web Worker — sem ele, na thread principal, em partes. Áudio longo
 * demais ou sem duração conhecida nem é decodificado (fica sem as duas). `signal` abandona a análise
 * antes de decodificar e no próximo trecho. O áudio decodificado só existe dentro desta função: sai
 * da memória ao terminar.
 */
export async function analyzeAudio(blob: Blob, duration: number, signal: AbortSignal): Promise<AssetAnalysis> {
  if (!withinMeasureLimits(duration, blob.size)) return TOO_LONG
  signal.throwIfAborted()
  decoder ??= new OfflineAudioContext({ numberOfChannels: 1, length: 1, sampleRate: DECODE_SAMPLE_RATE })
  const data = await blob.arrayBuffer()
  // A decodificação não pode ser interrompida: se algo começou a tocar enquanto o arquivo era lido, nem começa.
  signal.throwIfAborted()
  const decoded = await decoder.decodeAudioData(data)
  signal.throwIfAborted()
  if (decoded.duration > MEASURE_MAX_SECONDS) return TOO_LONG
  let measured: Measured | null = null
  if (workerUsable) {
    try {
      measured = await measureBuffer(decoded, signal, workerSink)
    } catch (err) {
      if (signal.aborted) throw err
      // Worker bloqueado ou com falha: daqui em diante a conta é feita na thread principal.
      console.warn('[StageCue] medição de volume: sem worker, medindo na thread principal', err)
      workerUsable = false
    }
  }
  const { loudness, waveform } = measured ?? (await measureBuffer(decoded, signal, inlineSink))
  return { loudness: toAssetLoudness(loudness), waveform }
}
