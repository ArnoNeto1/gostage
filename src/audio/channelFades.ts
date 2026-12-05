import { MICRO_FADE, WATCHDOG_MS } from './constants'
import type { PlayRegion } from './decisions'
import { OneShotTimer } from './oneShotTimer'
import { rampTo, rampWithAt, type RampCurve } from './ramp'
import type { ChannelTiming } from './types'

/** A rampa final começa com esta folga antes do fim da região (cobre o jitter do watchdog). */
export const END_GUARD = MICRO_FADE + (2 * WATCHDOG_MS) / 1000

/** 'auto' = fade do Trim Out; 'manual' = do operador (Fade All, botão Fade, transições). */
export type FadeKind = 'auto' | 'manual'

/** Fade interrompido por uma pausa — o resume continua de onde parou. */
export interface PausedFade {
  level: number
  remaining: number
  kind: FadeKind
}

/** Foto do fade em andamento no instante da pausa: o nível atual e o que faltava para zerar. */
export function pausedFadeOf(param: AudioParam, now: number, fadeEndsAt: number, kind: FadeKind): PausedFade {
  return { level: param.value, remaining: Math.max(MICRO_FADE, fadeEndsAt - now), kind }
}

/**
 * Continua o fade de onde parou: volta ao nível da pausa e segue até zero no tempo que faltava.
 * Devolve o instante (relógio do AudioContext) em que o fade termina.
 */
export function continuePausedFade(param: AudioParam, now: number, fade: PausedFade): number {
  param.cancelScheduledValues(now)
  param.setValueAtTime(param.value, now)
  param.linearRampToValueAtTime(fade.level, now + MICRO_FADE)
  param.linearRampToValueAtTime(0, now + MICRO_FADE + fade.remaining)
  return now + MICRO_FADE + fade.remaining
}

/** Preenche os tempos do canal (sem alocar) a partir da região tocada e da posição do <audio>. */
export function fillTiming(region: PlayRegion, position: number, out: ChannelTiming): ChannelTiming {
  out.position = position
  out.regionStart = region.start
  out.regionEnd = region.end
  out.length = region.length
  out.elapsed = Math.max(0, position - region.start)
  out.remaining = Math.max(0, region.end - position)
  return out
}

/**
 * Envelope de fade de um canal (o `fadeGain`): tipo e fim do fade, fade guardado na pausa e os timers de
 * fim e de pausa. O status do canal continua com o canal; aqui só a mecânica das rampas.
 */
export class ChannelFade {
  kind: FadeKind | null = null
  endsAt = Number.POSITIVE_INFINITY
  /** Fade interrompido por uma pausa — o resume continua de onde parou. */
  paused: PausedFade | null = null
  /** Fade-in de uma cue pausada ainda carregando (aplicado no resume). */
  pendingIn = 0
  /** O fade automático do fim do corte já foi pedido. */
  endStarted = false
  readonly finishTimer = new OneShotTimer()
  readonly pauseTimer = new OneShotTimer()

  private readonly ctx: AudioContext
  private readonly finish: () => void
  readonly node: GainNode

  constructor(ctx: AudioContext, node: GainNode, finish: () => void) {
    this.ctx = ctx
    this.node = node
    this.finish = finish
  }

  /** Pausa: guarda o fade em andamento (se `wasFading`), silencia em micro-fade e chama `onSilent` ao zerar. */
  mute(wasFading: boolean, onSilent: () => void): void {
    const now = this.ctx.currentTime
    if (wasFading && this.kind) this.paused = pausedFadeOf(this.node.gain, now, this.endsAt, this.kind)
    this.finishTimer.clear()
    this.endsAt = Number.POSITIVE_INFINITY
    this.kind = null
    const end = rampTo(this.node.gain, 0, MICRO_FADE, now)
    this.pauseTimer.set((end - now) * 1000 + 5, onSilent)
  }

  /** Retoma: continua o fade interrompido (`fade`) ou sobe a 1 em `fadeIn`. */
  restore(fade: PausedFade | null, fadeIn: number): void {
    const now = this.ctx.currentTime
    if (fade) {
      this.endsAt = continuePausedFade(this.node.gain, now, fade)
      this.finishTimer.set((MICRO_FADE + fade.remaining) * 1000 + 30, this.finish)
    } else {
      rampTo(this.node.gain, 1, fadeIn, now)
    }
  }

  /** Busca durante o fade automático do fim do corte: cancela e volta a 1 em micro-fade. */
  cancelAuto(): void {
    this.finishTimer.clear()
    this.endsAt = Number.POSITIVE_INFINITY
    this.kind = null
    rampTo(this.node.gain, 1, MICRO_FADE, this.ctx.currentTime)
  }

  /** Depois de uma busca: esquece o fade automático pausado; sem fade nenhum, o do fim do corte pode vir de novo. */
  forgetAuto(): void {
    if (this.paused?.kind === 'auto') this.paused = null
    if (this.kind === null && this.paused === null) this.endStarted = false
  }

  /** Fade-out até zero (com `at`, a rampa só começa nesse instante). Se já está em fade e este não encurta, só marca o tipo e devolve `false`. */
  begin(duration: number, kind: FadeKind, curve: RampCurve, at: number | undefined, fading: boolean): boolean {
    const now = this.ctx.currentTime
    const from = Math.max(now, at ?? now)
    const wanted = from + Math.max(duration, MICRO_FADE)
    if (fading && this.endsAt <= wanted) {
      if (kind === 'manual') this.kind = 'manual'
      return false
    }
    const end = rampWithAt(curve, this.node.gain, 0, duration, now, from)
    this.endsAt = end
    this.kind = kind === 'manual' || this.kind === 'manual' ? 'manual' : 'auto'
    this.finishTimer.set((end - now) * 1000 + 30, this.finish)
    return true
  }
}
