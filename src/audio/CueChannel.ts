import type { Cue, EqBands } from '../domain/types'
import { clamp } from '../domain/validation'
import type { EntryChannel } from './alignedEntry'
import type { AssetRegistry } from './AssetRegistry'
import { MICRO_FADE, STOP_GRACE, WATCHDOG_MS } from './constants'
import { autoEndFade, loopCrossfadeFor, playRegion, type PlayRegion } from './decisions'
import { followDue, type FollowDue, type FollowPlan } from './followPlan'
import { rampTo, rampWith, rampWithAt, type RampCurve } from './ramp'
import { ChannelLevels } from './channelLevels'
import { OneShotTimer } from './oneShotTimer'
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
  /** Hora de emendar na próxima (uma vez por disparo): a duração da troca e o plano que ela cumpre. */
  onFollow(channel: CueChannel, due: FollowDue): void
}

export interface CueChannelOptions {
  ctx: AudioContext
  output: AudioNode
  registry: AssetRegistry
  cue: Cue
  loopCrossfade: number
  /** Ganho linear de "Nivelar o volume das músicas" (1 = sem ajuste). */
  leveling: number
  /** Posição (s, no arquivo) em que o disparo começa (emenda com plano); sem isso, no Trim In. */
  startAt?: number
  hooks: ChannelHooks
}

let sequence = 0

/**
 * Um disparo de cue no Bus A — instância independente (várias tocam juntas sem se cortar).
 * Cadeia: [SegmentDeck: <audio> → MediaElementSource → segGain] → fadeGain (envelope) → ChannelLevels
 * (volumeGain → equalizador da faixa) → musicBus.
 * Fade e volume em nós separados: mexer no fader durante um fade não quebra o fade.
 * O volumeGain leva o volume do operador × o nivelamento; o fader continua mostrando só o volume.
 */
export class CueChannel implements EntryChannel {
  readonly id: string
  readonly cueId: string
  readonly assetId: string
  readonly trimIn: number
  /** Onde o <audio> abre (s, no arquivo): o `startAt` da emenda com plano, ou o Trim In. */
  readonly openAt: number
  name: string
  status: ChannelStatus = 'loading'
  loop: boolean
  startedAt = 0
  /** Fade-out padrão desta cue (usado quando outra cue "Fade Out Anterior" a derruba). */
  fadeOutDefault: number

  private readonly ctx: AudioContext
  private readonly hooks: ChannelHooks
  private readonly fadeGain: GainNode
  private readonly levels: ChannelLevels
  private readonly deck: SegmentDeck
  private trimOut: number | null
  private loopCrossfade: number
  /** "Emendar na próxima": segundos antes do fim (0 = não emenda). */
  private followSeconds: number
  /** Troca inteligente: a emenda sai no ponto do plano em vez de faltando N s (`null` = a de hoje). */
  private followPlan: FollowPlan | null = null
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
  /** Entrada alinhada pedida antes do play() resolver: sobe assim que ele resolver. */
  private pendingEntry: { at: number; duration: number } | null = null
  private stopRequestedAt = 0
  private readonly finishTimer = new OneShotTimer()
  private readonly pauseTimer = new OneShotTimer()

  constructor(opts: CueChannelOptions) {
    const { ctx, cue, registry } = opts
    if (!cue.assetId) throw new Error('Faixa sem arquivo de áudio')
    const assetId = cue.assetId
    this.id = `ch${++sequence}`
    this.cueId = cue.id
    this.assetId = assetId
    this.trimIn = Math.max(0, cue.trimIn)
    this.openAt = opts.startAt ?? this.trimIn
    this.name = cue.name
    this.loop = cue.loop
    this.fadeOutDefault = cue.fadeOut
    this.trimOut = cue.trimOut
    this.loopCrossfade = opts.loopCrossfade
    this.followSeconds = cue.autoFollow ? cue.autoFollowSeconds : 0
    this.ctx = ctx
    this.hooks = opts.hooks
    this.duration = registry.getDuration(assetId)
    this.fadeGain = new GainNode(ctx, { gain: 0 })
    this.levels = new ChannelLevels(ctx, { volume: cue.volume, leveling: opts.leveling, eq: cue.eq, output: opts.output })
    this.fadeGain.connect(this.levels.input)
    this.deck = new SegmentDeck({
      ctx,
      registry,
      assetId,
      trimIn: this.trimIn,
      openAt: this.openAt,
      destination: this.fadeGain,
      isRunning: () => this.status === 'playing' || this.status === 'fading',
      isLooping: () => this.loop,
      onFatal: (err) => this.fail(err),
      onDuration: (seconds) => {
        this.duration = seconds
      },
    })
  }

  /** Volume do operador (o fader); o nivelamento fica por baixo, em ChannelLevels. */
  get volume(): number { return this.levels.volume }

  /** Conta como "tocando" (inclui carregando, pausado e em fade). */
  get isActive(): boolean {
    return this.status === 'loading' || this.status === 'playing' || this.status === 'paused' || this.status === 'fading'
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  /** O start() já foi pedido (a pré-armada e a próxima da entrada alinhada esperam por ele). */
  get isStarted(): boolean { return this.started }

  /** Dá para emendar a partir dele: tocando, ou no fade automático do fim do corte (não num do operador). */
  get followable(): boolean { return this.status === 'playing' || (this.status === 'fading' && this.fadeKind === 'auto') }

  /** Busca (ou giro de loop) em andamento. */
  get seeking(): boolean { return this.deck.isBusy }

  /** Posição do <audio> principal (s, no arquivo); `null` se ainda não abriu. */
  readPosition(): number | null { return this.deck.position }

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
    this.levels.prime(cue.volume, leveling, cue.eq)
  }

  /** Pré-carrega o <audio> no Trim In, sem tocar (GO instantâneo depois). */
  prepare(): Promise<void> {
    return this.deck.ensureMain().then(() => undefined)
  }

  /** `curve` 'equalPower' nas transições cruzadas (a que sai usa a mesma curva, descendo). `hold`: fica muda até o `enterAt`. */
  async start(fadeIn: number, curve: RampCurve = 'linear', hold = false): Promise<void> {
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
      if (!hold) rampWith(curve, this.fadeGain.gain, 1, fadeIn, this.ctx.currentTime)
      else if (this.pendingEntry) this.enterAt(this.pendingEntry.at, this.pendingEntry.duration)
      this.hooks.onChange(this)
    } catch (err) {
      this.fail(err)
    }
  }

  /** Entrada alinhada: começa a tocar muda; só sobe no `enterAt`. */
  startHeld(): void { void this.start(0, 'equalPower', true) }

  /**
   * Entrada alinhada: sobe de 0 a 1 em potência constante a partir de `at` (relógio do AudioContext).
   * Ainda carregando, sobe quando o play() resolver (a partir dele, se `at` já passou).
   */
  enterAt(at: number, duration: number): void {
    if (this.dead) return
    if (this.status !== 'playing') {
      this.pendingEntry = { at, duration }
      return
    }
    this.pendingEntry = null
    rampWithAt('equalPower', this.fadeGain.gain, 1, duration, this.ctx.currentTime, at)
  }

  /** Velocidade do <audio> (empurrão da entrada alinhada); o tom fica. */
  setRate(rate: number): void { if (!this.dead) this.deck.setRate(rate) }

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
    this.finishTimer.clear()
    this.fadeEndsAt = Number.POSITIVE_INFINITY
    this.fadeKind = null
    const end = rampTo(this.fadeGain.gain, 0, MICRO_FADE, now)
    this.status = 'paused'
    this.pauseTimer.set((end - now) * 1000 + 5, () => {
      if (this.status === 'paused') this.deck.pauseMain()
    })
    this.hooks.onChange(this)
  }

  resume(): void {
    if (this.dead || this.status !== 'paused') return
    this.pauseTimer.clear()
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
          this.finishTimer.set((MICRO_FADE + fade.remaining) * 1000 + 30, () => this.finish())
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
      this.finishTimer.clear()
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
    this.levels.setVolume(volume)
    this.hooks.onChange(this)
  }

  /** Nivelamento ligado/desligado com a faixa tocando: vai ao ganho novo numa rampa longa, sem salto. */
  setLeveling(leveling: number): void {
    if (!this.dead) this.levels.setLeveling(leveling, this.started)
  }

  /** Equalizador da faixa mudou no editor (ou por Desfazer): vai aos ganhos novos em rampa curta. */
  setEq(eq: EqBands): void {
    if (!this.dead) this.levels.setEq(eq, this.started)
  }

  setFollowPlan(plan: FollowPlan | null): void { this.followPlan = plan }

  /** A troca alinhada pendente foi desfeita: a emenda volta a poder avisar (se `followDue` deixar). */
  rearmFollow(): void { this.followFired = false }

  setLoop(loop: boolean): void {
    if (this.dead || this.loop === loop) return
    this.loop = loop
    if (!loop) this.deck.dropNext()
    this.hooks.onChange(this)
  }

  /** Fade-out e fim. Se já está em fade, só encurta (nunca alonga). Com `at`, a rampa só começa nesse instante. */
  fadeOut(duration: number, kind: FadeKind = 'manual', curve: RampCurve = 'linear', at?: number): void {
    if (this.dead || this.status === 'stopping') return
    if (this.status === 'loading' || this.status === 'paused') {
      this.stop()
      return
    }
    const now = this.ctx.currentTime
    const from = Math.max(now, at ?? now)
    const wanted = from + Math.max(duration, MICRO_FADE)
    if (this.status === 'fading' && this.fadeEndsAt <= wanted) {
      if (kind === 'manual') this.fadeKind = 'manual'
      return
    }
    const end = rampWithAt(curve, this.fadeGain.gain, 0, duration, now, from)
    this.fadeEndsAt = end
    this.fadeKind = kind === 'manual' || this.fadeKind === 'manual' ? 'manual' : 'auto'
    this.status = 'fading'
    this.finishTimer.set((end - now) * 1000 + 30, () => this.finish())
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
    // Emendar na próxima: avisa uma vez (no ponto do plano, se houver). Fade do operador (botão
    // Abaixar, Abaixar tudo, transição) cancela a emenda; o fade automático do fim do corte não.
    if (!this.followFired && this.followable) {
      const due = followDue({ followSeconds: this.followSeconds, plan: this.followPlan, position, regionLength: region.length, remaining })
      if (due) {
        this.followFired = true
        this.hooks.onFollow(this, due)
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
    this.finishTimer.clear()
    this.pauseTimer.clear()
    this.deck.dispose()
    this.fadeGain.disconnect()
    this.levels.disconnect()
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
    this.finishTimer.set((end - now) * 1000 + 30, () => this.finish())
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
    this.pauseTimer.clear()
    rampTo(this.fadeGain.gain, 0, MICRO_FADE, this.ctx.currentTime)
    this.finishTimer.set(MICRO_FADE * 1000 + 30, () => this.dispose())
    this.hooks.onError(this, message)
  }
}
