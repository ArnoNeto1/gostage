import type { Cue, EqBands, LowerMode } from '../domain/types'
import { clamp } from '../domain/validation'
import type { EntryChannel } from './alignedEntry'
import { MICRO_FADE, STOP_GRACE } from './constants'
import { autoEndFade, loopCrossfadeFor, playRegion, type PlayRegion } from './decisions'
import { followDue, type FollowPlan } from './followPlan'
import { rampTo, rampWith, rampWithAt, type RampCurve } from './ramp'
import { ChannelLevels } from './channelLevels'
import { ChannelFade, END_GUARD, fillTiming, type FadeKind } from './channelFades'
import { ChannelLower } from './channelLower'
import { mediaKeyOf } from './mediaSource'
import type { ChannelHooks, CueChannelOptions } from './channelTypes'
import { SegmentDeck } from './SegmentDeck'
import type { ChannelInfo, ChannelStatus, ChannelTiming } from './types'
import { Vamp } from './vampTurn'

export type { ChannelHooks, CueChannelOptions } from './channelTypes'

let sequence = 0

/**
 * Um disparo de cue no Bus A — instância independente (várias tocam juntas sem se cortar).
 * Cadeia: [SegmentDeck: <audio> → MediaElementSource → segGain] → fadeGain (envelope) → ChannelLower (o
 * Abaixar sem parar) → ChannelLevels (volumeGain → equalizador da faixa) → musicBus.
 * Fade, Abaixar e volume em nós separados: mexer no fader ou abaixar durante um fade não quebra o fade.
 * O volumeGain leva o volume do operador × o nivelamento; o fader continua mostrando só o volume.
 */
export class CueChannel implements EntryChannel {
  readonly id: string
  readonly cueId: string
  readonly assetId: string
  readonly trimIn: number
  /** Onde o <audio> abre (s, no arquivo): o `startAt` da emenda com plano, ou o Trim In. */
  readonly openAt: number
  /** Onde a faixa passa a soar: o ponto de entrada da troca na batida, ou a abertura. */
  private readonly entryAt: number
  name: string
  status: ChannelStatus = 'loading'
  loop: boolean
  startedAt = 0
  /** Fade-out padrão desta cue (usado quando outra cue "Fade Out Anterior" a derruba). */
  fadeOutDefault: number

  private readonly ctx: AudioContext
  private readonly hooks: ChannelHooks
  private readonly fadeGain: GainNode
  private readonly fade: ChannelFade
  /** Abaixar sem parar: ganho próprio depois do envelope (os fades da faixa seguem valendo por cima). */
  private readonly lowering: ChannelLower
  private readonly levels: ChannelLevels
  private readonly deck: SegmentDeck
  /** Repetir trecho (`null` = a faixa não repete trecho). */
  private vamp: Vamp | null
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
  /** Entrada alinhada pedida antes do play() resolver: sobe assim que ele resolver. */
  private pendingEntry: { at: number; duration: number } | null = null
  private stopRequestedAt = 0

  constructor(opts: CueChannelOptions) {
    const { ctx, cue, registry } = opts
    const assetId = mediaKeyOf(cue) // áudio do banco ou vídeo da pasta "midia"
    if (!assetId) throw new Error('Faixa sem arquivo de áudio')
    this.id = `ch${++sequence}`
    this.cueId = cue.id
    this.assetId = assetId
    this.trimIn = Math.max(0, cue.trimIn)
    this.openAt = opts.startAt ?? this.trimIn
    this.entryAt = Math.max(this.openAt, opts.entryAt ?? this.openAt)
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
    this.fade = new ChannelFade(ctx, this.fadeGain, () => this.finish())
    this.lowering = new ChannelLower(ctx, {
      isPaused: () => this.status === 'paused',
      canPause: () => this.status === 'loading' || this.status === 'playing' || (this.status === 'fading' && this.fade.kind === 'auto'),
      pause: () => this.pause(),
      resume: () => this.resumePlayback(),
      onChange: () => this.hooks.onChange(this),
    })
    this.levels = new ChannelLevels(ctx, { volume: cue.volume, leveling: opts.leveling, eq: cue.eq, output: opts.output })
    this.fadeGain.connect(this.lowering.node)
    this.lowering.node.connect(this.levels.input)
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
    this.vamp = this.createVamp(cue)
  }

  /** Volume do operador (o fader); o nivelamento fica por baixo, em ChannelLevels. */
  get volume(): number { return this.levels.volume }

  /** Conta como "tocando" (inclui carregando, pausado e em fade). */
  get isActive(): boolean {
    return this.status === 'loading' || this.status === 'playing' || this.status === 'paused' || this.status === 'fading'
  }

  get isDisposed(): boolean { return this.disposed }

  /** O <video> desta linha (telão); `null` em música. */
  videoElement(): HTMLVideoElement | null { return this.disposed ? null : this.deck.video }
  /** Quanto falta do fade-out em curso (s); 0 = sem fade (o telão tira a imagem junto com o som). */
  fadeLeft(): number { return this.status === 'fading' ? Math.max(0, this.fade.endsAt - this.ctx.currentTime) : 0 }

  /** O start() já foi pedido (a pré-armada e a próxima da entrada alinhada esperam por ele). */
  get isStarted(): boolean { return this.started }

  /**
   * Dá para emendar a partir dele: tocando, ou no fade automático do fim do corte (não num do operador). Muda ou
   * pausada pelo Abaixar, não: a emenda espera o Subir (no fundo, vale).
   */
  get followable(): boolean {
    return !this.lowering.silenced && (this.status === 'playing' || (this.status === 'fading' && this.fade.kind === 'auto'))
  }

  /** Busca (ou giro de loop) em andamento. */
  get seeking(): boolean { return this.deck.isBusy }

  /** Voltas do Repetir trecho já dadas (a entrada alinhada não empurra o salto de uma delas). */
  get vampTurns(): number { return this.vamp?.turns ?? 0 }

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
    this.vamp?.dispose()
    this.vamp = this.createVamp(cue)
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
        this.fade.pendingIn = fadeIn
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
    const wasFading = this.status === 'fading'
    this.status = 'paused'
    this.vamp?.pause()
    this.fade.mute(wasFading, () => {
      if (this.status === 'paused') this.deck.pauseMain()
    })
    this.hooks.onChange(this)
  }

  resume(): void {
    // O Continuar numa faixa pausada pelo Abaixar vale o Subir: ela não volta a tocar muda.
    if (this.status === 'paused' && this.lowering.state === 'pausa') this.lowering.raise()
    this.resumePlayback()
  }

  private resumePlayback(): void {
    if (this.dead || this.status !== 'paused') return
    this.fade.pauseTimer.clear()
    if (!this.playStarted) {
      // Ainda carregando: só desfaz a pausa pendente.
      this.status = 'loading'
      this.hooks.onChange(this)
      return
    }
    const fade = this.fade.paused
    this.fade.paused = null
    const fadeIn = this.fade.pendingIn
    this.fade.pendingIn = 0
    this.status = fade ? 'fading' : 'playing'
    this.fade.kind = fade ? fade.kind : null
    this.hooks.onChange(this)
    this.deck
      .resumeMain()
      .then(() => {
        if (this.dead || (this.status !== 'playing' && this.status !== 'fading')) return
        this.fade.restore(this.status === 'fading' ? fade : null, fadeIn)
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
    if (this.status === 'fading' && this.fade.kind === 'auto') {
      this.fade.cancelAuto()
      this.status = 'playing'
      this.hooks.onChange(this)
    }
    this.fade.forgetAuto()
    const target = clamp(position, region.start, last)
    this.vamp?.seek(target)
    this.deck.seek(target)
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
    else this.vamp?.off() // o Repetir assume: a repetição do trecho acaba
    this.hooks.onChange(this)
  }

  /** TOCAR com a faixa repetindo o trecho: sai no fim da volta que está tocando. */
  exitVamp(): void { if (!this.dead) this.vamp?.exit() }

  /**
   * Fade-out e fim. Se já está em fade, só encurta (nunca alonga). Com `at`, a rampa só começa nesse instante.
   * O do operador (e o de uma transição) acaba a repetição do trecho: a faixa sai reta, como hoje.
   */
  fadeOut(duration: number, kind: FadeKind = 'manual', curve: RampCurve = 'linear', at?: number): void {
    if (this.dead || this.status === 'stopping') return
    if (kind === 'manual') this.vamp?.off()
    if (this.status === 'loading' || this.status === 'paused') {
      this.stop()
      return
    }
    if (!this.fade.begin(duration, kind, curve, at, this.status === 'fading')) return
    this.status = 'fading'
    this.hooks.onChange(this)
  }

  /**
   * Abaixar sem parar, em `duration`: 'fundo' até `level`, 'mudo' ou 'pausa' (até 0, e então pausa no lugar). Não
   * mexe no Repetir trecho nem nos fades da faixa; já abaixada, troca de jeito a partir do ganho de agora.
   */
  lower(mode: LowerMode, level: number, duration: number): void {
    if (!this.dead && this.status !== 'stopping') this.lowering.lower(mode, level, duration)
  }

  /** Subir: volta ao volume normal em `duration`, do ganho de agora. Saindo pelo operador (Abaixar e parar, transição), segue saindo. */
  raise(duration: number): void {
    if (this.dead || this.status === 'stopping' || (this.status === 'fading' && this.fade.kind === 'manual')) return
    this.lowering.raise(duration)
  }

  /** Emenda saindo do fundo: entra no mesmo fundo da que sai (`from`), antes de soar. Fora do fundo, nada muda. */
  inheritFundo(from: CueChannel): void { if (!this.dead) this.lowering.inheritFundo(from.lowering) }

  /** O volume do fundo mudou nos ajustes: no fundo, vai a ele já (muda, pausada ou sem Abaixar, nada muda). */
  relevel(level: number): void { if (!this.dead) this.lowering.relevel(level) }

  /** Stop "imediato": micro-fade de 20 ms e libera tudo. */
  stop(): void {
    if (this.dead || this.status === 'stopping') return
    this.vamp?.off()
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
    // Repetir trecho: repetindo, o canal não olha fim, emenda nem fade do fim. Saindo, a faixa já segue reta
    // até o fim: tudo vale como numa faixa comum (a emenda no ponto dela, com a troca ajustada).
    if (this.vamp?.tick(now, position) === 'repeating') return
    if (this.deck.ended) {
      this.finish()
      return
    }
    // Emendar na próxima: avisa uma vez (no ponto do plano, se houver). Fade do operador (Abaixar e parar,
    // Abaixar e parar tudo, transição) cancela a emenda; o fade automático do fim do corte não. Muda ou
    // pausada pelo Abaixar, a emenda espera o Subir; no fundo, vale (`followable`).
    if (!this.followFired && this.followable) {
      const due = followDue({ followSeconds: this.followSeconds, plan: this.followPlan, position, regionLength: region.length, remaining })
      if (due) {
        this.followFired = true
        this.hooks.onFollow(this, due)
      }
    }
    if (!this.fade.endStarted && this.status === 'playing') {
      const fade = autoEndFade(region, this.trimOut, this.duration, this.fadeOutDefault)
      if (fade > 0 && remaining <= fade) {
        this.fade.endStarted = true
        this.fadeOut(Math.max(remaining, MICRO_FADE), 'auto')
        return
      }
    }
    // Fim da região é limite rígido: rampa até zero terminando nele (com folga para o jitter do watchdog).
    if (remaining <= END_GUARD) this.rampToEnd(Math.max(remaining, MICRO_FADE))
  }

  readTiming(out: ChannelTiming): ChannelTiming {
    const region = this.region()
    return fillTiming(region, this.deck.position ?? region.start, out)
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
      vamp: this.vamp?.state ?? 'off',
      lowered: this.lowering.state,
    }
  }

  /** Libera elementos, nós, ObjectURLs e timers. Idempotente. Só chame com o canal já mudo. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.status !== 'error') this.status = 'ended'
    this.fade.finishTimer.clear()
    this.fade.pauseTimer.clear()
    this.vamp?.dispose()
    this.deck.dispose()
    this.fadeGain.disconnect()
    this.lowering.dispose()
    this.levels.disconnect()
  }

  // ------------------------------------------------------------------ interno

  private region(): PlayRegion {
    return playRegion(this.duration, this.trimIn, this.trimOut)
  }

  private createVamp(cue: Cue): Vamp | null {
    const { deck, entryAt } = this
    return Vamp.of(cue, { deck, entryAt, region: () => this.region(), onChange: () => this.hooks.onChange(this) })
  }

  /** Rampa do envelope até zero e libera ao terminar (a saída do trecho, se ainda em curso, vira off antes). */
  private rampToEnd(duration: number): void {
    if (this.status === 'stopping') return
    this.vamp?.off()
    const now = this.ctx.currentTime
    const end = rampTo(this.fadeGain.gain, 0, duration, now)
    this.status = 'stopping'
    this.stopRequestedAt = now
    this.fade.finishTimer.set((end - now) * 1000 + 30, () => this.finish())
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
    this.fade.pauseTimer.clear()
    rampTo(this.fadeGain.gain, 0, MICRO_FADE, this.ctx.currentTime)
    this.fade.finishTimer.set(MICRO_FADE * 1000 + 30, () => this.dispose())
    this.hooks.onError(this, message)
  }
}
