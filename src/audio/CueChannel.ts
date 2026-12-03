import type { Cue, EqBands } from '../domain/types'
import { clamp } from '../domain/validation'
import type { AssetRegistry } from './AssetRegistry'
import { FADER_RAMP, LEVELING, MAX_CUE_GAIN, MICRO_FADE, STOP_GRACE, WATCHDOG_MS } from './constants'
import { autoEndFade, followCrossfade, loopCrossfadeFor, playRegion, type PlayRegion } from './decisions'
import { createEqChain, type EqChain } from './eq'
import { primeParam, rampTo, rampWith, type RampCurve } from './ramp'
import { SegmentDeck } from './SegmentDeck'
import type { ChannelInfo, ChannelStatus, ChannelTiming } from './types'

/** A rampa final começa com esta folga antes do fim da região (cobre o jitter do watchdog). */
const END_GUARD = MICRO_FADE + (2 * WATCHDOG_MS) / 1000

/** 'auto' = fade do Trim Out; 'manual' = do operador (Fade All, botão Fade, transições). */
type FadeKind = 'auto' | 'manual'

export interface ChannelHooks {
  onChange(channel: CueChannel): void
  onEnded(channel: CueChannel): void
  onError(channel: CueChannel, message: string): void
  /** Hora de emendar na próxima (uma vez por disparo); `crossfade` = o que falta tocar. */
  onFollow(channel: CueChannel, crossfade: number): void
}

export interface CueChannelOptions {
  ctx: AudioContext
  output: AudioNode
  registry: AssetRegistry
  cue: Cue
  loopCrossfade: number
  /** Ganho linear de "Nivelar o volume das músicas" (1 = sem ajuste). */
  leveling: number
  hooks: ChannelHooks
}

let sequence = 0

/** Ganho de nivelamento aceitável (ganho linear positivo e finito; o resto vira "sem ajuste"). */
const safeLeveling = (gain: number): number => (Number.isFinite(gain) && gain > 0 ? gain : 1)

/**
 * Um disparo de cue no Bus A — instância independente (várias tocam juntas sem se cortar).
 * Cadeia: [SegmentDeck: <audio> → MediaElementSource → segGain] → fadeGain (envelope) → volumeGain (nível)
 * → eq (equalizador da faixa) → musicBus.
 * Fade e volume em nós separados: mexer no fader durante um fade não quebra o fade.
 * O volumeGain leva o volume do operador × o nivelamento; o fader continua mostrando só o volume.
 */
export class CueChannel {
  readonly id: string
  readonly cueId: string
  readonly assetId: string
  readonly trimIn: number
  name: string
  status: ChannelStatus = 'loading'
  loop: boolean
  volume: number
  startedAt = 0
  /** Fade-out padrão desta cue (usado quando outra cue "Fade Out Anterior" a derruba). */
  fadeOutDefault: number

  private readonly ctx: AudioContext
  private readonly hooks: ChannelHooks
  private readonly fadeGain: GainNode
  private readonly volumeGain: GainNode
  private readonly eq: EqChain
  private readonly deck: SegmentDeck
  private leveling: number
  private trimOut: number | null
  private loopCrossfade: number
  /** "Emendar na próxima": segundos antes do fim (0 = não emenda). */
  private followSeconds: number
  private followFired = false
  private duration: number
  private started = false
  /** O play() do elemento já resolveu (o áudio chegou a correr). */
  private playStarted = false
  private disposed = false
  private endFadeStarted = false
  private fadeKind: FadeKind | null = null
  private fadeEndsAt = Number.POSITIVE_INFINITY
  /** Fade interrompido por uma pausa — o resume continua de onde parou. */
  private pausedFade: { level: number; remaining: number; kind: FadeKind } | null = null
  /** Fade-in de uma cue pausada ainda carregando (aplicado no resume). */
  private pendingFadeIn = 0
  private stopRequestedAt = 0
  private finishTimer: ReturnType<typeof setTimeout> | null = null
  private pauseTimer: ReturnType<typeof setTimeout> | null = null

  constructor(opts: CueChannelOptions) {
    const { ctx, cue, registry } = opts
    if (!cue.assetId) throw new Error('Faixa sem arquivo de áudio')
    const assetId = cue.assetId
    this.id = `ch${++sequence}`
    this.cueId = cue.id
    this.assetId = assetId
    this.trimIn = Math.max(0, cue.trimIn)
    this.name = cue.name
    this.loop = cue.loop
    this.volume = clamp(cue.volume, 0, MAX_CUE_GAIN)
    this.fadeOutDefault = cue.fadeOut
    this.trimOut = cue.trimOut
    this.loopCrossfade = opts.loopCrossfade
    this.followSeconds = cue.autoFollow ? cue.autoFollowSeconds : 0
    this.ctx = ctx
    this.hooks = opts.hooks
    this.duration = registry.getDuration(assetId)
    this.leveling = safeLeveling(opts.leveling)
    this.fadeGain = new GainNode(ctx, { gain: 0 })
    this.volumeGain = new GainNode(ctx, { gain: this.volume * this.leveling })
    this.eq = createEqChain(ctx, cue.eq)
    this.fadeGain.connect(this.volumeGain)
    this.volumeGain.connect(this.eq.input)
    this.eq.output.connect(opts.output)
    this.deck = new SegmentDeck({
      ctx,
      registry,
      assetId,
      trimIn: this.trimIn,
      destination: this.fadeGain,
      isRunning: () => this.status === 'playing' || this.status === 'fading',
      isLooping: () => this.loop,
      onFatal: (err) => this.fail(err),
      onDuration: (seconds) => {
        this.duration = seconds
      },
    })
  }

  /** Conta como "tocando" (inclui carregando, pausado e em fade). */
  get isActive(): boolean {
    return this.status === 'loading' || this.status === 'playing' || this.status === 'paused' || this.status === 'fading'
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  /** Terminado, com erro ou descartado: não aceita mais comandos. */
  private get dead(): boolean {
    return this.disposed || this.status === 'ended' || this.status === 'error'
  }

  /** Atualiza um canal pré-armado (ainda mudo) com a versão atual da cue e o nivelamento vigente. */
  refresh(cue: Cue, loopCrossfade: number, leveling: number): void {
    if (this.started || this.dead) return
    this.name = cue.name
    this.loop = cue.loop
    this.fadeOutDefault = cue.fadeOut
    this.trimOut = cue.trimOut
    this.loopCrossfade = loopCrossfade
    this.followSeconds = cue.autoFollow ? cue.autoFollowSeconds : 0
    this.volume = clamp(cue.volume, 0, MAX_CUE_GAIN)
    this.leveling = safeLeveling(leveling)
    primeParam(this.volumeGain.gain, this.volume * this.leveling, this.ctx.currentTime)
    this.eq.prime(cue.eq, this.ctx.currentTime)
  }

  /** Pré-carrega o <audio> no Trim In, sem tocar (GO instantâneo depois). */
  prepare(): Promise<void> {
    return this.deck.ensureMain().then(() => undefined)
  }

  /** `curve` 'equalPower' nas transições cruzadas (a que sai usa a mesma curva, descendo). */
  async start(fadeIn: number, curve: RampCurve = 'linear'): Promise<void> {
    if (this.started || this.dead) return
    this.started = true
    this.startedAt = Date.now()
    try {
      await this.deck.playMain()
      this.playStarted = true
      if (this.dead) return
      if (this.status === 'paused') {
        // Pausada durante o carregamento: fica parada e muda; o resume aplica o fade-in.
        this.pendingFadeIn = fadeIn
        this.deck.pauseMain()
        return
      }
      if (this.status !== 'loading') return
      this.status = 'playing'
      // Ganho 0 até o play() resolver; só então a rampa sobe — sem estalo mesmo entrando no refrão.
      rampWith(curve, this.fadeGain.gain, 1, fadeIn, this.ctx.currentTime)
      this.hooks.onChange(this)
    } catch (err) {
      this.fail(err)
    }
  }

  pause(): void {
    if (this.dead) return
    if (this.status === 'loading') {
      // Pausa pedida antes do áudio começar: vale assim que o play() resolver.
      if (this.started) {
        this.status = 'paused'
        this.hooks.onChange(this)
      }
      return
    }
    if (this.status !== 'playing' && this.status !== 'fading') return
    const now = this.ctx.currentTime
    if (this.status === 'fading' && this.fadeKind) {
      this.pausedFade = {
        level: this.fadeGain.gain.value,
        remaining: Math.max(MICRO_FADE, this.fadeEndsAt - now),
        kind: this.fadeKind,
      }
    }
    this.clearFinishTimer()
    this.fadeEndsAt = Number.POSITIVE_INFINITY
    this.fadeKind = null
    const end = rampTo(this.fadeGain.gain, 0, MICRO_FADE, now)
    this.status = 'paused'
    this.clearPauseTimer()
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null
      if (this.status === 'paused') this.deck.pauseMain()
    }, (end - now) * 1000 + 5)
    this.hooks.onChange(this)
  }

  resume(): void {
    if (this.dead || this.status !== 'paused') return
    this.clearPauseTimer()
    if (!this.playStarted) {
      // Ainda carregando: só desfaz a pausa pendente.
      this.status = 'loading'
      this.hooks.onChange(this)
      return
    }
    const fade = this.pausedFade
    this.pausedFade = null
    const fadeIn = this.pendingFadeIn
    this.pendingFadeIn = 0
    this.status = fade ? 'fading' : 'playing'
    this.fadeKind = fade ? fade.kind : null
    this.hooks.onChange(this)
    this.deck
      .resumeMain()
      .then(() => {
        if (this.dead || (this.status !== 'playing' && this.status !== 'fading')) return
        const now = this.ctx.currentTime
        if (fade && this.status === 'fading') {
          // Continua o fade de onde parou: volta ao nível da pausa e segue até zero no tempo que faltava.
          const param = this.fadeGain.gain
          param.cancelScheduledValues(now)
          param.setValueAtTime(param.value, now)
          param.linearRampToValueAtTime(fade.level, now + MICRO_FADE)
          param.linearRampToValueAtTime(0, now + MICRO_FADE + fade.remaining)
          this.fadeEndsAt = now + MICRO_FADE + fade.remaining
          this.setFinishTimer((MICRO_FADE + fade.remaining) * 1000 + 30)
        } else {
          rampTo(this.fadeGain.gain, 1, fadeIn, now)
        }
      })
      .catch((err: unknown) => this.handlePlayError(err))
  }

  /**
   * Busca (posição absoluta no arquivo) com micro-fades. Cancela só o fade automático do
   * Trim Out; fades do operador (Fade All, botão Fade, transições) continuam.
   */
  seek(position: number): void {
    if (this.dead) return
    if (this.status !== 'playing' && this.status !== 'paused' && this.status !== 'fading') return
    const region = this.region()
    const last = Number.isFinite(region.end) ? Math.max(region.start, region.end - 0.05) : Number.POSITIVE_INFINITY
    if (this.status === 'fading' && this.fadeKind === 'auto') {
      this.clearFinishTimer()
      this.fadeEndsAt = Number.POSITIVE_INFINITY
      this.fadeKind = null
      this.status = 'playing'
      rampTo(this.fadeGain.gain, 1, MICRO_FADE, this.ctx.currentTime)
      this.hooks.onChange(this)
    }
    if (this.pausedFade?.kind === 'auto') this.pausedFade = null
    if (this.fadeKind === null && this.pausedFade === null) this.endFadeStarted = false
    this.deck.seek(clamp(position, region.start, last))
  }

  setVolume(volume: number): void {
    if (this.dead) return
    this.volume = clamp(volume, 0, MAX_CUE_GAIN)
    rampTo(this.volumeGain.gain, this.volume * this.leveling, FADER_RAMP, this.ctx.currentTime, FADER_RAMP)
    this.hooks.onChange(this)
  }

  /** Nivelamento ligado/desligado com a faixa tocando: vai ao ganho novo numa rampa longa, sem salto. */
  setLeveling(leveling: number): void {
    const next = safeLeveling(leveling)
    if (this.dead || next === this.leveling) return
    this.leveling = next
    const now = this.ctx.currentTime
    if (this.started) rampTo(this.volumeGain.gain, this.volume * next, LEVELING.rampSeconds, now)
    else primeParam(this.volumeGain.gain, this.volume * next, now) // pré-armado: ainda mudo
  }

  /** Equalizador da faixa mudou no editor (ou por Desfazer): vai aos ganhos novos em rampa curta. */
  setEq(eq: EqBands): void {
    if (this.dead) return
    if (this.started) this.eq.set(eq, this.ctx.currentTime)
    else this.eq.prime(eq, this.ctx.currentTime) // pré-armado: ainda mudo
  }

  setLoop(loop: boolean): void {
    if (this.dead || this.loop === loop) return
    this.loop = loop
    if (!loop) this.deck.dropNext()
    this.hooks.onChange(this)
  }

  /** Fade-out e fim. Se já está em fade, só encurta (nunca alonga). */
  fadeOut(duration: number, kind: FadeKind = 'manual', curve: RampCurve = 'linear'): void {
    if (this.dead || this.status === 'stopping') return
    if (this.status === 'loading' || this.status === 'paused') {
      this.stop()
      return
    }
    const now = this.ctx.currentTime
    const wanted = now + Math.max(duration, MICRO_FADE)
    if (this.status === 'fading' && this.fadeEndsAt <= wanted) {
      if (kind === 'manual') this.fadeKind = 'manual'
      return
    }
    const end = rampWith(curve, this.fadeGain.gain, 0, duration, now)
    this.fadeEndsAt = end
    this.fadeKind = kind === 'manual' || this.fadeKind === 'manual' ? 'manual' : 'auto'
    this.status = 'fading'
    this.setFinishTimer((end - now) * 1000 + 30)
    this.hooks.onChange(this)
  }

  /** Stop "imediato": micro-fade de 20 ms e libera tudo. */
  stop(): void {
    if (this.dead || this.status === 'stopping') return
    if (!this.started || !this.playStarted) {
      // Ainda não soou (pré-armado ou carregando): libera direto.
      this.finish()
      return
    }
    this.rampToEnd(MICRO_FADE)
  }

  /** Watchdog do motor (~20 ms): Trim Out, loop e fim de faixa. */
  tick(now: number): void {
    if (this.dead) return
    if (this.status === 'stopping') {
      if (now - this.stopRequestedAt > STOP_GRACE) this.finish()
      return
    }
    if (this.status !== 'playing' && this.status !== 'fading') return
    const position = this.deck.position
    if (position === null || this.deck.isBusy) return
    const region = this.region()
    const remaining = region.end - position

    if (this.loop) {
      this.deck.loopTick(remaining, loopCrossfadeFor(region.length, this.loopCrossfade))
      return
    }
    if (this.deck.ended) {
      this.finish()
      return
    }
    // Emendar na próxima: avisa uma vez. Fade do operador (botão Abaixar, Abaixar tudo, transição)
    // cancela a emenda; o fade automático do fim do corte não.
    if (!this.followFired && (this.status === 'playing' || this.fadeKind === 'auto')) {
      const crossfade = followCrossfade(this.followSeconds, region.length, remaining)
      if (crossfade !== null) {
        this.followFired = true
        this.hooks.onFollow(this, Math.max(crossfade, MICRO_FADE))
      }
    }
    if (!this.endFadeStarted && this.status === 'playing') {
      const fade = autoEndFade(region, this.trimOut, this.duration, this.fadeOutDefault)
      if (fade > 0 && remaining <= fade) {
        this.endFadeStarted = true
        this.fadeOut(Math.max(remaining, MICRO_FADE), 'auto')
        return
      }
    }
    // Fim da região é limite rígido: rampa até zero terminando nele (com folga para o jitter do watchdog).
    if (remaining <= END_GUARD) this.rampToEnd(Math.max(remaining, MICRO_FADE))
  }

  readTiming(out: ChannelTiming): ChannelTiming {
    const region = this.region()
    const position = this.deck.position ?? region.start
    out.position = position
    out.regionStart = region.start
    out.regionEnd = region.end
    out.length = region.length
    out.elapsed = Math.max(0, position - region.start)
    out.remaining = Math.max(0, region.end - position)
    return out
  }

  toInfo(): ChannelInfo {
    return {
      id: this.id,
      cueId: this.cueId,
      name: this.name,
      status: this.status,
      loop: this.loop,
      volume: this.volume,
      startedAt: this.startedAt,
    }
  }

  /** Libera elementos, nós, ObjectURLs e timers. Idempotente. Só chame com o canal já mudo. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.status !== 'error') this.status = 'ended'
    this.clearFinishTimer()
    this.clearPauseTimer()
    this.deck.dispose()
    this.fadeGain.disconnect()
    this.volumeGain.disconnect()
    this.eq.disconnect()
  }

  // ------------------------------------------------------------------ interno

  private region(): PlayRegion {
    return playRegion(this.duration, this.trimIn, this.trimOut)
  }

  /** Rampa do envelope até zero e libera ao terminar. */
  private rampToEnd(duration: number): void {
    if (this.status === 'stopping') return
    const now = this.ctx.currentTime
    const end = rampTo(this.fadeGain.gain, 0, duration, now)
    this.status = 'stopping'
    this.stopRequestedAt = now
    this.setFinishTimer((end - now) * 1000 + 30)
    this.hooks.onChange(this)
  }

  private handlePlayError(err: unknown): void {
    // AbortError = play() interrompido por um pause()/descarte nosso: esperado, não é falha.
    if (err instanceof DOMException && err.name === 'AbortError') return
    this.fail(err)
  }

  private finish(): void {
    if (this.disposed) return
    this.status = 'ended'
    this.dispose()
    this.hooks.onEnded(this)
  }

  /** Falha: avisa já, mas silencia com micro-fade antes de liberar (sem estalo). */
  private fail(err: unknown): void {
    if (this.dead) return
    this.status = 'error'
    const message = err instanceof Error ? err.message : String(err)
    this.clearPauseTimer()
    rampTo(this.fadeGain.gain, 0, MICRO_FADE, this.ctx.currentTime)
    this.setFinishTimer(MICRO_FADE * 1000 + 30, () => this.dispose())
    this.hooks.onError(this, message)
  }

  private setFinishTimer(ms: number, action: () => void = () => this.finish()): void {
    this.clearFinishTimer()
    this.finishTimer = setTimeout(() => {
      this.finishTimer = null
      action()
    }, ms)
  }

  private clearFinishTimer(): void {
    if (this.finishTimer !== null) {
      clearTimeout(this.finishTimer)
      this.finishTimer = null
    }
  }

  private clearPauseTimer(): void {
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer)
      this.pauseTimer = null
    }
  }
}
