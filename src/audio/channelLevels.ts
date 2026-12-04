import type { EqBands } from '../domain/types'
import { clamp } from '../domain/validation'
import { FADER_RAMP, LEVELING, MAX_CUE_GAIN } from './constants'
import { createEqChain, type EqChain } from './eq'
import { primeParam, rampTo } from './ramp'

/** Ganho de nivelamento aceitável (ganho linear positivo e finito; o resto vira "sem ajuste"). */
const safeLeveling = (gain: number): number => (Number.isFinite(gain) && gain > 0 ? gain : 1)

export interface ChannelLevelsOptions {
  volume: number
  /** Ganho linear de "Nivelar o volume das músicas" (1 = sem ajuste). */
  leveling: number
  eq: EqBands
  output: AudioNode
}

/**
 * Os níveis de um disparo: volumeGain (volume do operador × nivelamento) → equalizador da faixa → saída.
 * O fader continua mostrando só o volume; o nivelamento fica por baixo.
 */
export class ChannelLevels {
  /** Onde o envelope (fadeGain) do canal liga. */
  readonly input: AudioNode

  private readonly ctx: AudioContext
  private readonly volumeGain: GainNode
  private readonly eq: EqChain
  private level: number
  private leveling: number

  constructor(ctx: AudioContext, opts: ChannelLevelsOptions) {
    this.ctx = ctx
    this.level = clamp(opts.volume, 0, MAX_CUE_GAIN)
    this.leveling = safeLeveling(opts.leveling)
    this.volumeGain = new GainNode(ctx, { gain: this.level * this.leveling })
    this.eq = createEqChain(ctx, opts.eq)
    this.volumeGain.connect(this.eq.input)
    this.eq.output.connect(opts.output)
    this.input = this.volumeGain
  }

  get volume(): number {
    return this.level
  }

  setVolume(volume: number): void {
    this.level = clamp(volume, 0, MAX_CUE_GAIN)
    rampTo(this.volumeGain.gain, this.level * this.leveling, FADER_RAMP, this.ctx.currentTime, FADER_RAMP)
  }

  /** Nivelamento ligado/desligado com a faixa tocando: vai ao ganho novo numa rampa longa, sem salto. */
  setLeveling(leveling: number, started: boolean): void {
    const next = safeLeveling(leveling)
    if (next === this.leveling) return
    this.leveling = next
    const now = this.ctx.currentTime
    if (started) rampTo(this.volumeGain.gain, this.level * next, LEVELING.rampSeconds, now)
    else primeParam(this.volumeGain.gain, this.level * next, now) // pré-armado: ainda mudo
  }

  /** Equalizador da faixa mudou no editor (ou por Desfazer): vai aos ganhos novos em rampa curta. */
  setEq(eq: EqBands, started: boolean): void {
    if (started) this.eq.set(eq, this.ctx.currentTime)
    else this.eq.prime(eq, this.ctx.currentTime) // pré-armado: ainda mudo
  }

  /** Canal pré-armado (ainda mudo): assume os níveis atuais da cue sem rampa. */
  prime(volume: number, leveling: number, eq: EqBands): void {
    this.level = clamp(volume, 0, MAX_CUE_GAIN)
    this.leveling = safeLeveling(leveling)
    primeParam(this.volumeGain.gain, this.level * this.leveling, this.ctx.currentTime)
    this.eq.prime(eq, this.ctx.currentTime)
  }

  disconnect(): void {
    this.volumeGain.disconnect()
    this.eq.disconnect()
  }
}
