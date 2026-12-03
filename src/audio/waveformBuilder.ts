import type { AssetWaveform } from '../domain/types'
import { dbToWaveformByte, waveformBins } from '../domain/waveform'

/** Forma de onda pronta, com os arrays donos do próprio ArrayBuffer (dá para transferir do worker). */
export interface BuiltWaveform extends AssetWaveform {
  peak: Uint8Array<ArrayBuffer>
  rms: Uint8Array<ArrayBuffer>
}

/**
 * Forma de onda em fluxo (como a medição de volume): recebe o áudio em trechos de qualquer tamanho,
 * na ordem, e guarda por bin o pico (a maior |amostra| entre os canais) e o RMS (a média dos
 * quadrados de todos os canais), em dB num byte. Cada canal soma os quadrados na ordem das amostras e
 * os canais só se juntam no fim do bin: o resultado é o mesmo, bit a bit, qualquer que seja o tamanho
 * dos trechos. Precisa saber de antemão quantos quadros vêm (a resolução depende da duração).
 */
export class WaveformBuilder {
  private readonly channelCount: number
  private readonly frames: number
  private readonly duration: number
  private readonly bins: number
  private readonly peak: Uint8Array<ArrayBuffer>
  private readonly rms: Uint8Array<ArrayBuffer>
  /** Soma dos quadrados de cada canal no bin atual. */
  private readonly sums: Float64Array
  private binPeak = 0
  private bin = 0
  private binStart = 0
  private binEnd: number
  /** Quadros recebidos até agora. */
  private received = 0

  constructor(sampleRate: number, channelCount: number, frames: number) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError('Taxa de amostragem inválida')
    this.channelCount = Math.max(1, Math.floor(channelCount))
    this.frames = Number.isFinite(frames) && frames > 0 ? Math.floor(frames) : 0
    this.duration = this.frames / sampleRate
    this.bins = waveformBins(this.duration)
    this.peak = new Uint8Array(this.bins)
    this.rms = new Uint8Array(this.bins)
    this.sums = new Float64Array(this.channelCount)
    this.binEnd = this.endOf(0)
  }

  /** Mais um trecho: um Float32Array por canal, todos do mesmo tamanho. */
  push(channels: readonly Float32Array[]): void {
    const count = channels.length > 0 ? channels[0].length : 0
    for (let offset = 0; offset < count; ) {
      // Áudio com menos quadros que bins: há bins vazios, que só passam adiante.
      while (this.received >= this.binEnd) this.closeBin()
      const take = Math.min(count - offset, this.binEnd - this.received)
      let peak = this.binPeak
      for (let c = 0; c < this.channelCount; c++) {
        const data = channels[c]
        if (!data) continue
        let sum = this.sums[c]
        for (let n = offset, end = offset + take; n < end; n++) {
          const v = data[n]
          const magnitude = v < 0 ? -v : v
          if (magnitude > peak) peak = magnitude
          sum += v * v
        }
        this.sums[c] = sum
      }
      this.binPeak = peak
      offset += take
      this.received += take
    }
  }

  /** A forma de onda pronta (bins sem áudio ficam em 0). Chame uma vez, depois do último trecho. */
  result(): BuiltWaveform {
    while (this.bin < this.bins) this.closeBin()
    return { duration: this.duration, peak: this.peak, rms: this.rms }
  }

  /** Quadro onde o bin termina. O último fica com o que sobrar (se vier mais áudio que o anunciado). */
  private endOf(bin: number): number {
    return bin >= this.bins - 1 ? Number.POSITIVE_INFINITY : Math.floor(((bin + 1) * this.frames) / this.bins)
  }

  private closeBin(): void {
    const frames = Math.min(this.received, this.binEnd) - this.binStart
    let total = 0
    for (let c = 0; c < this.channelCount; c++) {
      total += this.sums[c]
      this.sums[c] = 0
    }
    if (frames > 0) {
      this.peak[this.bin] = dbToWaveformByte(20 * Math.log10(this.binPeak))
      this.rms[this.bin] = dbToWaveformByte(10 * Math.log10(total / (frames * this.channelCount)))
    }
    this.binPeak = 0
    this.binStart = this.binEnd
    this.bin += 1
    this.binEnd = this.endOf(this.bin)
  }
}

/** Forma de onda de um áudio inteiro de uma vez (um Float32Array por canal). */
export function buildWaveform(channels: readonly Float32Array[], sampleRate: number): BuiltWaveform {
  const builder = new WaveformBuilder(sampleRate, channels.length, channels.length > 0 ? channels[0].length : 0)
  builder.push(channels)
  return builder.result()
}
