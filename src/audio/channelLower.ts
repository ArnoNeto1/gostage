import type { LowerMode } from '../domain/types'
import { FADER_RAMP } from './constants'
import { OneShotTimer } from './oneShotTimer'
import { primeParam, rampTo } from './ramp'

/** No jeito 'pausa', a faixa pausa este tanto (ms) depois do fim da descida: a rampa já chegou a zero. */
const PAUSE_AFTER_MS = 30

/** O que o Abaixar usa do canal dono (o CueChannel). */
export interface LowerHost {
  /** Pausado agora (pelo operador ou pelo jeito 'pausa'). */
  isPaused(): boolean
  /** Pode pausar no fim da descida: tocando, carregando ou no fade do fim do corte (saindo pelo operador, não). */
  canPause(): boolean
  /** A pausa de sempre, no lugar. */
  pause(): void
  /** A retomada de sempre, de onde parou. */
  resume(): void
  /** O jeito mudou: o snapshot fica sabendo. */
  onChange(): void
}

/**
 * Abaixar sem parar: um ganho próprio, logo depois do envelope do canal (fadeGain → este → níveis). Os fades da
 * faixa (fade-in, entrada alinhada, fim do corte, micro-fades da pausa, Abaixar e parar) seguem no envelope e
 * valem por cima: o som é o produto dos dois.
 * - 'fundo' desce até o volume do fundo e segue tocando; 'mudo' desce até 0 e segue tocando; 'pausa' desce até 0
 *   e então pausa no lugar. Essa pausa é do Abaixar: o Subir retoma. Uma faixa que o operador já tinha pausado
 *   continua pausada (abaixar e subir só mexem no volume dela).
 * - Abaixar de novo troca de jeito, e o Subir volta a 1: sempre do ganho de agora, em rampa (nunca salta).
 * - A emenda saindo do fundo entra no mesmo fundo (`inheritFundo`), e o volume do fundo mudado nos ajustes vale já
 *   para quem está no fundo (`relevel`).
 */
export class ChannelLower {
  readonly node: GainNode
  private readonly ctx: AudioContext
  private readonly host: LowerHost
  private mode: LowerMode | null = null
  /** Onde o ganho vai parar (1 sem abaixar). */
  private target = 1
  /** Quando (relógio do AudioContext) a última rampa do ganho acaba. */
  private rampEnd = 0
  /** A pausa do canal é do jeito 'pausa': o Subir a desfaz. */
  private holdsPause = false
  /** O tempo da última descida: o Continuar de uma faixa pausada pelo Abaixar sobe nele. */
  private lastDuration = 0
  private readonly pauseTimer = new OneShotTimer()

  constructor(ctx: AudioContext, host: LowerHost) {
    this.ctx = ctx
    this.host = host
    this.node = new GainNode(ctx, { gain: 1 })
  }

  /** Como a faixa está abaixada (`null` = no volume normal). */
  get state(): LowerMode | null {
    return this.mode
  }

  /** Muda ou pausada pelo Abaixar: a emenda espera o Subir. No fundo, vale. */
  get silenced(): boolean {
    return this.mode === 'mudo' || this.mode === 'pausa'
  }

  /** Abaixa no jeito pedido, em `duration`; já abaixada, troca de jeito a partir do ganho de agora. */
  lower(mode: LowerMode, level: number, duration: number): void {
    const target = mode === 'fundo' ? level : 0
    if (mode === this.mode && target === this.target) return
    const now = this.ctx.currentTime
    this.pauseTimer.clear()
    // Da pausa do Abaixar para o fundo ou o mudo: a faixa volta a tocar, do zero.
    const resume = this.holdsPause
    this.holdsPause = false
    this.mode = mode
    this.target = target
    this.lastDuration = duration
    const end = rampTo(this.node.gain, target, duration, now)
    this.rampEnd = end
    if (resume) this.host.resume()
    else if (mode === 'pausa' && !this.host.isPaused()) {
      this.pauseTimer.set((end - now) * 1000 + PAUSE_AFTER_MS, () => this.pauseHere())
    }
    this.host.onChange()
  }

  /** Subir: volta a 1 em `duration`, do ganho de agora; com a pausa do Abaixar, retoma de onde parou. */
  raise(duration: number = this.lastDuration): void {
    if (this.mode === null) return
    this.pauseTimer.clear()
    const resume = this.holdsPause
    this.holdsPause = false
    this.mode = null
    this.target = 1
    this.rampEnd = rampTo(this.node.gain, 1, duration, this.ctx.currentTime)
    if (resume) this.host.resume()
    this.host.onChange()
  }

  /**
   * Emenda saindo do fundo: esta faixa (a próxima, que ainda não soa: o envelope dela está em 0) entra no mesmo
   * fundo da que sai, com o mesmo ganho do Abaixar a cada instante (se a outra ainda desce, o resto da descida).
   * Sem som ainda, o ganho vai direto ao da outra: não há subida nem descida audível.
   */
  inheritFundo(other: ChannelLower): void {
    if (other.mode !== 'fundo') return
    const now = this.ctx.currentTime
    const descending = other.rampEnd > now
    this.pauseTimer.clear()
    this.holdsPause = false
    this.mode = 'fundo'
    this.target = other.target
    this.lastDuration = other.lastDuration
    this.rampEnd = other.rampEnd
    primeParam(this.node.gain, descending ? other.node.gain.value : other.target, now)
    if (descending) this.node.gain.linearRampToValueAtTime(other.target, other.rampEnd)
    this.host.onChange()
  }

  /**
   * O volume do fundo mudou nos ajustes: no fundo, a faixa vai a ele já, na rampa curta do fader de volume; se ainda
   * desce, acaba no volume novo na hora em que acabaria. Muda, pausada pelo Abaixar ou sem Abaixar: nada muda.
   */
  relevel(level: number): void {
    if (this.mode !== 'fundo' || level === this.target) return
    const now = this.ctx.currentTime
    this.target = level
    this.rampEnd = rampTo(this.node.gain, level, Math.max(FADER_RAMP, this.rampEnd - now), now, FADER_RAMP)
  }

  dispose(): void {
    this.pauseTimer.clear()
    this.node.disconnect()
  }

  /** Fim da descida no jeito 'pausa': pausa no lugar. Se o operador pausou no meio da descida, a pausa passa a ser do Abaixar. */
  private pauseHere(): void {
    if (this.mode !== 'pausa') return
    if (this.host.isPaused()) {
      this.holdsPause = true
    } else if (this.host.canPause()) {
      this.holdsPause = true
      this.host.pause()
    }
  }
}
