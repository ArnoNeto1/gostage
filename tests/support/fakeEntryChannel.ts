import type { EntryChannel } from '../../src/audio/alignedEntry'
import type { FollowPlan } from '../../src/audio/followPlan'
import type { ChannelStatus } from '../../src/audio/types'

// A entrada alinhada com canais de mentira (sem Web Audio): o plano de exemplo e o canal que guarda tudo.

/** Na batida: sai de A em 40 s, com troca de 3 s; B entra em 6 s e abre 2 s antes (em 4 s). */
export const BEAT: FollowPlan = { kind: 'beat', exitAt: 40, crossfade: 3, startAt: 6, preroll: 2, rate: 1, nextCueId: 'b' }

interface Fade {
  duration: number
  kind: string
  curve: string
  at: number | undefined
}

/** A entrada sem ninguém ouvindo o compromisso. */
export const noCommit = (): void => undefined

/** Canal de mentira: guarda tudo o que a entrada pediu a ele. */
export class FakeChannel implements EntryChannel {
  status: ChannelStatus
  fadeKind: 'auto' | 'manual' | null = null
  seeking = false
  isStarted: boolean
  readonly openAt: number
  /** Voltas do Repetir trecho que a faixa já deu. */
  vampTurns = 0
  position: number | null
  rate = 1
  starts = 0
  stops = 0
  /** Quantas vezes a emenda foi rearmada (a troca pendente desfeita). */
  rearms = 0
  readonly seeks: number[] = []
  readonly rates: number[] = []
  readonly entries: Array<{ at: number; duration: number }> = []
  readonly fades: Fade[] = []

  constructor(init: { status?: ChannelStatus; position?: number | null; openAt?: number; started?: boolean } = {}) {
    this.status = init.status ?? 'playing'
    this.position = init.position === undefined ? 0 : init.position
    this.openAt = init.openAt ?? 0
    this.isStarted = init.started ?? true
  }

  get followable(): boolean {
    return this.status === 'playing' || (this.status === 'fading' && this.fadeKind === 'auto')
  }

  /** Quantas vezes a entrada mexeu na faixa (começar, buscar, subir, abaixar, parar ou rearmar a emenda). */
  get touched(): number {
    return this.starts + this.stops + this.rearms + this.seeks.length + this.entries.length + this.fades.length
  }

  readPosition(): number | null {
    return this.position
  }

  startHeld(): void {
    this.starts++
    this.isStarted = true
    this.status = 'loading'
  }

  seek(position: number): void {
    this.seeks.push(position)
    this.seeking = true
  }

  setRate(rate: number): void {
    this.rates.push(rate)
    this.rate = rate
  }

  enterAt(at: number, duration: number): void {
    this.entries.push({ at, duration })
  }

  fadeOut(duration: number, kind: 'manual', curve: 'equalPower', at?: number): void {
    this.fades.push({ duration, kind, curve, at })
    this.status = 'fading'
    this.fadeKind = kind
  }

  stop(): void {
    this.stops++
    this.status = 'stopping'
  }

  rearmFollow(): void {
    this.rearms++
  }
}
