// Medição de loudness ITU-R BS.1770-4 / EBU R128 (funções puras, sem Web Audio) — testada em
// tests/loudness.test.ts com os sinais de referência da EBU (Tech 3341).
import type { AssetWaveform } from '../domain/types'

/** Coeficientes de um biquad com a0 = 1: y = b0·x + b1·x₋₁ + b2·x₋₂ − a1·y₋₁ − a2·y₋₂. */
export interface Biquad {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

/**
 * Filtro K da BS.1770-4 calculado para a taxa de amostragem real (transformada bilinear, com as
 * mesmas constantes do libebur128). Estágio 1: shelf alto (+4 dB acima de ~1,7 kHz, o efeito da
 * cabeça); estágio 2: passa-altas RLB (~38 Hz). Em 48 kHz dá a tabela da norma.
 */
export function kWeighting(sampleRate: number): readonly [shelf: Biquad, highPass: Biquad] {
  const k = Math.tan((Math.PI * 1681.974450955533) / sampleRate)
  const q = 0.7071752369554196
  const vh = Math.pow(10, 3.999843853973347 / 20)
  const vb = Math.pow(vh, 0.4996667741545416)
  const a0 = 1 + k / q + k * k
  const shelf: Biquad = {
    b0: (vh + (vb * k) / q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  }
  const kh = Math.tan((Math.PI * 38.13547087602444) / sampleRate)
  const qh = 0.5003270373238773
  const h0 = 1 + kh / qh + kh * kh
  const highPass: Biquad = { b0: 1, b1: -2, b2: 1, a1: (2 * (kh * kh - 1)) / h0, a2: (1 - kh / qh + kh * kh) / h0 }
  return [shelf, highPass]
}

/**
 * Peso de cada canal na soma (BS.1770-4): 1 nos da frente, 1,41 nos surrounds, LFE fora (5.1 na
 * ordem do Web Audio: L R C LFE SL SR). Mono conta como "dual mono" (peso 2): o StageCue toca mono
 * igual nas duas caixas, e é assim que ele soa — o mesmo que o "dualmono" do ffmpeg.
 */
export function channelWeights(channelCount: number): Float64Array {
  if (channelCount === 1) return Float64Array.of(2)
  if (channelCount === 6) return Float64Array.of(1, 1, 1, 0, 1.41, 1.41)
  return new Float64Array(channelCount).fill(1)
}

const LOUDNESS_OFFSET = -0.691
const ABSOLUTE_GATE_LUFS = -70
const RELATIVE_GATE_LU = -10
/** Bloco de 400 ms = 4 passos de 100 ms (blocos com sobreposição de 75%). */
const STEPS_PER_BLOCK = 4

/** Energia (soma ponderada das médias quadráticas) que corresponde a uma loudness em LUFS. */
const energyOf = (lufs: number): number => Math.pow(10, (lufs - LOUDNESS_OFFSET) / 10)

/** Média das energias acima do limiar; NaN se nenhuma passa. */
function meanAbove(energies: Float64Array, threshold: number): number {
  let sum = 0
  let count = 0
  for (const energy of energies) {
    if (energy > threshold) {
      sum += energy
      count += 1
    }
  }
  return count > 0 ? sum / count : Number.NaN
}

export interface LoudnessResult {
  /** Loudness integrada (LUFS); `null` = nenhum bloco passou do gate (silêncio ou menos de 400 ms). */
  lufs: number | null
  /** Pico de amostra (dBFS); `null` = silêncio digital. */
  peakDb: number | null
}

/**
 * Loudness integrada em fluxo: recebe o áudio em trechos de qualquer tamanho (o estado dos filtros e
 * dos blocos continua de um trecho para o outro) e guarda só um número por 100 ms de áudio.
 */
export class LoudnessMeter {
  private readonly channelCount: number
  private readonly weights: Float64Array
  private readonly shelf: Biquad
  private readonly highPass: Biquad
  /** Estado dos dois biquads de cada canal (forma direta II transposta): 4 números por canal. */
  private readonly state: Float64Array
  private readonly stepLength: number
  private stepFill = 0
  private stepEnergy = 0
  /** Energia de cada passo de 100 ms completo. */
  private steps = new Float64Array(1024)
  private stepCount = 0
  private peak = 0

  constructor(sampleRate: number, channelCount: number) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError('Taxa de amostragem inválida')
    this.channelCount = Math.max(1, Math.floor(channelCount))
    this.weights = channelWeights(this.channelCount)
    const [shelf, highPass] = kWeighting(sampleRate)
    this.shelf = shelf
    this.highPass = highPass
    this.state = new Float64Array(this.channelCount * 4)
    this.stepLength = Math.max(1, Math.round(sampleRate / 10))
  }

  /** Mede mais um trecho: um Float32Array por canal, todos do mesmo tamanho. */
  push(channels: readonly Float32Array[]): void {
    const frames = channels.length > 0 ? channels[0].length : 0
    for (let offset = 0; offset < frames; ) {
      const count = Math.min(this.stepLength - this.stepFill, frames - offset)
      for (let c = 0; c < this.channelCount; c++) {
        const data = channels[c]
        if (data) this.stepEnergy += this.weights[c] * this.filter(c, data, offset, count)
      }
      offset += count
      this.stepFill += count
      if (this.stepFill === this.stepLength) {
        this.addStep(this.stepEnergy / this.stepLength)
        this.stepEnergy = 0
        this.stepFill = 0
      }
    }
  }

  /** Loudness integrada (gate absoluto de −70 LUFS e relativo de −10 LU) e pico do que já foi medido. */
  result(): LoudnessResult {
    const peakDb = this.peak > 0 ? 20 * Math.log10(this.peak) : null
    const blocks = this.stepCount - STEPS_PER_BLOCK + 1
    if (blocks <= 0) return { lufs: null, peakDb }
    const energies = new Float64Array(blocks)
    for (let b = 0; b < blocks; b++) {
      let sum = 0
      for (let i = 0; i < STEPS_PER_BLOCK; i++) sum += this.steps[b + i]
      energies[b] = sum / STEPS_PER_BLOCK
    }
    const absolute = energyOf(ABSOLUTE_GATE_LUFS)
    const ungated = meanAbove(energies, absolute)
    if (Number.isNaN(ungated)) return { lufs: null, peakDb }
    // Passa quem está acima dos dois gates: o absoluto e 10 LU abaixo da média do que passou nele.
    const gated = meanAbove(energies, Math.max(absolute, ungated * Math.pow(10, RELATIVE_GATE_LU / 10)))
    return { lufs: LOUDNESS_OFFSET + 10 * Math.log10(gated), peakDb }
  }

  /** Filtro K num trecho de um canal (estado guardado entre chamadas); devolve a soma dos quadrados. */
  private filter(channel: number, x: Float32Array, from: number, count: number): number {
    const { b0, b1, b2, a1, a2 } = this.shelf
    const { b0: c0, b1: c1, b2: c2, a1: d1, a2: d2 } = this.highPass
    const state = this.state
    const at = channel * 4
    let z1 = state[at]
    let z2 = state[at + 1]
    let w1 = state[at + 2]
    let w2 = state[at + 3]
    let peak = this.peak
    let sum = 0
    for (let n = from, end = from + count; n < end; n++) {
      const v = x[n]
      const magnitude = v < 0 ? -v : v
      if (magnitude > peak) peak = magnitude
      const y = b0 * v + z1
      z1 = b1 * v - a1 * y + z2
      z2 = b2 * v - a2 * y
      const k = c0 * y + w1
      w1 = c1 * y - d1 * k + w2
      w2 = c2 * y - d2 * k
      sum += k * k
    }
    state[at] = z1
    state[at + 1] = z2
    state[at + 2] = w1
    state[at + 3] = w2
    this.peak = peak
    return sum
  }

  private addStep(energy: number): void {
    if (this.stepCount === this.steps.length) {
      const grown = new Float64Array(this.steps.length * 2)
      grown.set(this.steps)
      this.steps = grown
    }
    this.steps[this.stepCount] = energy
    this.stepCount += 1
  }
}

/** Mede um áudio inteiro de uma vez (um Float32Array por canal). */
export function measureLoudness(channels: readonly Float32Array[], sampleRate: number): LoudnessResult {
  const meter = new LoudnessMeter(sampleRate, channels.length)
  meter.push(channels)
  return meter.result()
}

/**
 * Mensagens da medição no Web Worker (loudness.worker.ts): o volume e a forma de onda saem da mesma
 * passada. Os trechos vão e voltam (reuso); `frames` (o total) define a resolução da forma de onda.
 */
export type LoudnessRequest =
  | { type: 'start'; sampleRate: number; channelCount: number; frames: number }
  | { type: 'chunk'; channels: Float32Array<ArrayBuffer>[] }
  | { type: 'finish' }

export type LoudnessReply =
  | { type: 'chunk'; channels: Float32Array<ArrayBuffer>[] }
  | { type: 'result'; result: LoudnessResult; waveform: AssetWaveform | null }
