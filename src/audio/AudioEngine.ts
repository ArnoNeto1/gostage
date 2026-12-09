import { DEFAULT_SETTINGS } from '../domain/defaults'
import type { Cue, EqBands, Pad, ProjectSettings } from '../domain/types'
import { AssetRegistry } from './AssetRegistry'
import { FADER_RAMP, PREVIEW_SECONDS, WATCHDOG_MS } from './constants'
import { ChannelCommands } from './channelCommands'
import { CuePlayer, type FollowStart } from './CuePlayer'
import { isPreviewId, type PadAction } from './decisions'
import { DuckState } from './duckState'
import { buildEngineSnapshot, keepsPendingNotice } from './engineSnapshot'
import type { FollowDue, FollowPlan } from './followPlan'
import { InputMixer } from './InputMixer'
import { createMasterChain, type MasterChain } from './masterChain'
import { createEndListeners } from './mediaSource'
import { OutputRouter } from './outputDevices'
import { PadCommands } from './padCommands'
import { PadPlayer } from './PadPlayer'
import { PreviewOutput } from './PreviewOutput'
import { primeParam, rampTo } from './ramp'
import type { ChannelInfo, ChannelTiming, EngineNotice, EngineSnapshot, MeterReading, PreviewPart } from './types'

type Listener = (snapshot: EngineSnapshot) => void

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * Motor de áudio do GoStage — singleton, totalmente fora do ciclo de render do React.
 * - Bus A (roteiro, CuePlayer): <audio> + MediaElementSource por disparo (memória baixa, seek instantâneo).
 * - Bus B (pads, PadPlayer): AudioBuffers pré-decodificados (latência mínima, polifonia real).
 * - Master: ducking só no Bus A, limiter brickwall, medidores L/R.
 * A UI recebe snapshots só em mudanças de ciclo de vida; medidores e tempos são lidos por frame via getters.
 */
export class AudioEngine {
  private static instance: AudioEngine | null = null

  static get(): AudioEngine {
    if (!AudioEngine.instance) AudioEngine.instance = new AudioEngine()
    return AudioEngine.instance
  }

  /** Para HMR/testes: descarta a instância atual, se houver. */
  static disposeInstance(): void {
    AudioEngine.instance?.dispose()
  }

  readonly registry = new AssetRegistry()

  private ctx: AudioContext | null = null
  private chain: MasterChain | null = null
  private cues: CuePlayer | null = null
  private pads: PadPlayer | null = null
  private settings: ProjectSettings = { ...DEFAULT_SETTINGS }
  /** Ducking: botão MICROFONE (manual) e voz nas entradas (automático), juntos. */
  private readonly duck = new DuckState()
  private watchdog: ReturnType<typeof setInterval> | null = null
  private activating: Promise<void> | null = null
  private readonly listeners = new Set<Listener>()
  private notifyQueued = false
  private lastNotice: EngineNotice | null = null
  private noticeSeq = 0
  /** Quem decide a emenda ("Emendar na próxima"): o controlador, que conhece o roteiro. */
  private followHandler: ((cueId: string, channelId: string, due: FollowDue) => void) | null = null
  private followCommitHandler: ((cueId: string) => void) | null = null
  private channelEndHandler: ((cueId: string, channelId: string, cut: boolean) => void) | null = null
  private readonly endListeners = createEndListeners()
  /** Saída de áudio do evento: escolha, nomes, devicechange e volta à saída padrão. */
  readonly outputs = new OutputRouter({
    getContext: () => this.ctx,
    onChange: () => {
      this.preview.syncDevices()
      this.queueNotify()
    },
    notice: (level, message) => this.notice(level, 'output', message),
  })
  /** Prévia do editor: nas caixas do evento ou no fone do operador (contexto próprio). */
  readonly preview = new PreviewOutput(this.registry, {
    main: () => (this.ctx && this.cues ? { ctx: this.ctx, player: this.cues } : null),
    resumeMain: () => void this.resume(),
    outputs: () => this.outputs.snapshot,
    onChange: () => this.queueNotify(),
    notice: (...args) => this.notice(...args),
  })
  /** Mesa de entradas ao vivo (microfone, violão): soma no inputBus; PANIC e fade não mexem nela. */
  readonly inputs = new InputMixer({
    notice: (level, message) => this.notice(level, 'input', message),
    onChange: () => this.queueNotify(),
  })
  private snapshot: EngineSnapshot = this.buildSnapshot()

  private constructor() {}

  // ------------------------------------------------------------------ ciclo de vida

  get isReady(): boolean {
    return this.ctx !== null && this.ctx.state !== 'closed'
  }

  /** Cria/retoma o AudioContext. Chame a partir de um gesto do usuário (política de autoplay). */
  activate(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'closed') return this.resume()
    if (!this.activating) {
      this.activating = this.doActivate().finally(() => {
        this.activating = null
      })
    }
    return this.activating
  }

  private async doActivate(): Promise<void> {
    const ctx = new AudioContext({ latencyHint: 'interactive' })
    const chain = createMasterChain(ctx, this.settings.masterVolume, this.settings.masterEq)
    this.ctx = ctx
    this.chain = chain
    this.cues = new CuePlayer({
      ctx,
      output: chain.musicBus,
      registry: this.registry,
      loopCrossfade: () => this.settings.loopCrossfade,
      onChange: () => this.queueNotify(),
      notice: (level, message, refId) => this.notice(level, 'cue', message, refId),
      onFollowDue: (cueId, channelId, due) => this.followHandler?.(cueId, channelId, due),
      onFollowCommitted: (cueId) => this.followCommitHandler?.(cueId),
      onChannelEnded: (cueId, channelId, cut) => (this.channelEndHandler?.(cueId, channelId, cut), this.endListeners.emit(cueId, channelId, cut)),
    })
    this.pads = new PadPlayer(ctx, chain.sfxBus, () => this.queueNotify(), () => this.settings.loopCrossfade)
    primeParam(chain.duckGain.gain, this.duck.active ? this.settings.duckLevel : 1, ctx.currentTime)
    ctx.addEventListener('statechange', this.onStateChange)
    ctx.addEventListener('error', this.onContextError)
    this.watchdog = setInterval(() => {
      this.cues?.tick(ctx.currentTime)
      this.preview.tick() // "Ouvir a volta" nas caixas do evento (no fone, o vigia do fone)
    }, WATCHDOG_MS)
    await ctx.resume()
    await this.outputs.attach()
    // Sem await: pedido de permissão aberto nunca segura a ativação das músicas e dos efeitos.
    void this.inputs.attach(ctx, chain.inputBus)
    void this.padCommands.decode(this.registry.padAssetIds())
    this.queueNotify()
  }

  async resume(): Promise<void> {
    const ctx = this.ctx
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return
    try {
      await ctx.resume()
    } catch (err) {
      this.notice('error', 'context', `Não foi possível retomar o áudio: ${errorMessage(err)}`)
    }
  }

  applySettings(next: ProjectSettings): void {
    const prev = this.settings
    this.settings = { ...next }
    // "Nivelar o volume das músicas" mudou: o que toca (roteiro e prévia) vai ao ganho novo em rampa.
    if (this.registry.setLeveling(next.levelMusic)) {
      this.cues?.refreshLeveling()
      this.preview.refreshLeveling()
    }
    // Volume do fundo mudou: as faixas no fundo vão a ele já, em rampa curta (como o ducking acompanha o duckLevel).
    if (prev.lowerLevel !== next.lowerLevel) this.cues?.setLowerLevel(next.lowerLevel)
    const ctx = this.ctx
    const chain = this.chain
    if (!ctx || !chain) return
    const now = ctx.currentTime
    if (prev.masterVolume !== next.masterVolume) {
      rampTo(chain.masterGain.gain, next.masterVolume, FADER_RAMP, now, FADER_RAMP)
    }
    // Equalizador do Geral (som da sala): só as faixas que mudaram, em rampa curta.
    chain.eq.set(next.masterEq, now)
    if (this.duck.active && prev.duckLevel !== next.duckLevel) {
      rampTo(chain.duckGain.gain, next.duckLevel, FADER_RAMP * 4, now)
    }
  }

  getSettings(): Readonly<ProjectSettings> {
    return this.settings
  }

  /** Troca de evento: para tudo e esquece os áudios do evento anterior. */
  resetForProject(): void {
    this.cues?.reset()
    this.preview.stop()
    this.pads?.releaseAll()
    this.registry.clear()
    this.queueNotify()
  }

  /** Descarta o motor inteiro (HMR/testes). */
  dispose(): void {
    if (this.watchdog !== null) clearInterval(this.watchdog)
    this.watchdog = null
    this.cues?.dispose()
    this.cues = null
    this.pads?.dispose()
    this.pads = null
    this.preview.dispose()
    this.outputs.detach()
    this.inputs.detach()
    const ctx = this.ctx
    if (ctx) {
      ctx.removeEventListener('statechange', this.onStateChange)
      ctx.removeEventListener('error', this.onContextError)
      void ctx.close().catch(() => undefined)
    }
    this.chain?.dispose()
    this.chain = null
    this.ctx = null
    this.registry.clear()
    this.listeners.clear()
    if (AudioEngine.instance === this) AudioEngine.instance = null
  }

  // ------------------------------------------------------------------ Bus A — roteiro

  /** Pré-carrega uma cue para o próximo GO sair na hora (`null` desarma). `scope`: as trocas pendentes que ele pode desfazer. */
  armCue(cue: Cue | null, scope?: (cueId: string) => boolean): void {
    this.cues?.arm(cue, scope)
  }

  /**
   * Dispara uma cue (transição + anti-clique-duplo de 400 ms). Retorna o id do canal ou `null`.
   * Com `follow`, é a emenda: entra em transição cruzada com a faixa que está terminando. `scope`: ver `CuePlayer.play`.
   */
  playCue(cue: Cue, follow?: FollowStart, scope?: (cueId: string) => boolean): string | null {
    const ctx = this.ctx
    const cues = this.cues
    if (!ctx || !cues) {
      this.notice('error', 'context', 'Ative o áudio antes de tocar', cue.id)
      return null
    }
    if (ctx.state !== 'running') void this.resume()
    return cues.play(cue, follow, undefined, scope)
  }

  /** "Emendar na próxima": o motor avisa a hora (com o plano da troca, se houver); o handler decide se a próxima entra. */
  setFollowHandler(handler: ((cueId: string, channelId: string, due: FollowDue) => void) | null): void {
    this.followHandler = handler
  }

  /** Troca alinhada (na batida, corte na batida) confirmada no compromisso: o handler anda a seleção. */
  setFollowCommitHandler(handler: ((cueId: string) => void) | null): void { this.followCommitHandler = handler }

  /** Fim de cada disparo do roteiro: sozinho ou cortado por um comando (`cut`). O Esperar pelo fim conta só o primeiro. */
  setChannelEndHandler(handler: ((cueId: string, channelId: string, cut: boolean) => void) | null): void { this.channelEndHandler = handler }
  /** Mais quem ouve o fim dos disparos (o telão); todos são chamados. Devolve o cancelamento. */
  addChannelEndListener(fn: (cueId: string, channelId: string, cut: boolean) => void): () => void { return this.endListeners.add(fn) }
  /** O <video> de um disparo do roteiro (linha de vídeo); `null` se não for vídeo ou já acabou. */
  videoOf(channelId: string): HTMLVideoElement | null { return this.cues?.get(channelId)?.videoElement() ?? null }
  fadeLeftOf(channelId: string): number { return this.cues?.get(channelId)?.fadeLeft() ?? 0 }

  /** Troca inteligente: o plano da emenda de um disparo do roteiro (`null` = a emenda de hoje, faltando N s). */
  setFollowPlan(channelId: string, plan: FollowPlan | null): void {
    this.cues?.setFollowPlan(channelId, plan)
  }

  stopCue(cueId: string): void {
    this.cues?.stopCue(cueId)
  }

  /** Equalizador de uma faixa mudou (editor, Desfazer/Refazer): vale já para os disparos e a prévia dela. */
  setCueEq(cueId: string, eq: EqBands): void {
    this.cues?.setCueEq(cueId, eq)
    this.preview.setCueEq(cueId, eq)
  }

  /** Comandos de canal (roteiro e prévia no fone): a lógica fica em `ChannelCommands`. */
  private readonly channels = new ChannelCommands({
    cues: () => this.cues,
    preview: this.preview,
    ctxState: () => this.ctx?.state,
    resume: () => void this.resume(),
    manualFadeOut: () => this.settings.manualFadeOut,
    lowering: () => this.settings,
  })

  pauseChannel(id: string): void { this.channels.pause(id) }
  resumeChannel(id: string): void { this.channels.resume(id) }
  seekChannel(id: string, position: number): void { this.channels.seek(id, position) }
  setChannelVolume(id: string, volume: number): void { this.channels.setVolume(id, volume) }
  setChannelLoop(id: string, loop: boolean): void { this.channels.setLoop(id, loop) }
  /** Abaixar e parar: fade-out e fim (no tempo do botão Abaixar, sem `duration`). */
  fadeOutChannel(id: string, duration?: number): void { this.channels.fadeOut(id, duration) }
  /** Abaixar sem parar, no jeito do ajuste do evento ("O botão Abaixar") e no tempo do botão Abaixar. */
  lowerChannel(id: string): void { this.channels.lower(id) }
  /** Subir: a faixa abaixada volta ao volume normal, no mesmo tempo (a pausada pelo Abaixar retoma). */
  raiseChannel(id: string): void { this.channels.raise(id) }
  stopChannel(id: string): void { this.channels.stop(id) }
  /** Volume do passo em `duration`: 1 sobe, entre 0 e 1 vai ao fundo, 0 fica muda (ou sai, com `stopAtZero`). */
  levelChannel(id: string, level: number, duration: number, stopAtZero: boolean): void { this.channels.level(id, level, duration, stopAtZero) }
  /** Os disparos do roteiro agora, sem as prévias e sem a próxima escondida de uma troca pendente. */
  liveChannels(): ChannelInfo[] { return this.cues?.infos().filter((ch) => !isPreviewId(ch.cueId)) ?? [] }
  /** Repetir trecho: o TOCAR sai da repetição do canal, no fim da volta que está tocando. */
  exitVamp(channelId: string): void { this.channels.exitVamp(channelId) }

  /** Preenche os tempos do canal (sem alocar). `false` se o canal não existe. */
  readChannelTiming(id: string, out: ChannelTiming): boolean { return this.channels.readTiming(id, out) }

  /**
   * Prévia no editor: `seconds` a partir do Trim In, o final até o Trim Out, a volta do trecho ou de um ponto do arquivo. Não
   * marca "já tocada", não aplica transição e substitui a anterior. Sai nas caixas do evento ou no fone (PreviewOutput).
   */
  previewCue(cue: Cue, part: PreviewPart, seconds: number = PREVIEW_SECONDS): Promise<string | null> {
    return this.preview.play(cue, part, seconds)
  }

  stopPreview(): void {
    this.preview.stop()
  }

  /** Posição atual (s) da cue ou da prévia dela — para "marcar In/Out aqui". `null` se não toca. */
  readCuePosition(cueId: string): number | null {
    return this.preview.positionOf(cueId) ?? this.cues?.positionOf(cueId) ?? null
  }

  // ------------------------------------------------------------------ Bus B — pads

  /** Preparo, disparo e liberação dos pads: a lógica fica em `PadCommands`. */
  private readonly padCommands = new PadCommands({
    registry: this.registry,
    ctx: () => this.ctx,
    pads: () => this.pads,
    resume: () => void this.resume(),
    queueNotify: () => this.queueNotify(),
    notice: (...args) => this.notice(...args),
  })

  preparePads(assetIds: Iterable<string>): void { this.padCommands.prepare(assetIds) }
  isPadReady(assetId: string): boolean { return this.padCommands.isReady(assetId) }
  triggerPad(pad: Pad): PadAction | false { return this.padCommands.trigger(pad) }
  stopPad(padId: string): void { this.pads?.stopPad(padId) }
  fadeOutPad(padId: string, duration: number): void { this.pads?.fadePad(padId, duration) }
  setPadVolume(padId: string, volume: number): void { this.pads?.setVolume(padId, volume) }
  releasePad(padId: string): void { this.padCommands.release(padId) }

  /** Nenhum pad usa mais este áudio (pad trocado ou esvaziado): libera a RAM do AudioBuffer. */
  releasePadAudio(assetId: string): void { this.registry.dropDecoded(assetId) }

  /** Progresso 0–1 do pad dentro do trecho (voz mais recente); −1 se parado. */
  readPadProgress(padId: string): number { return this.pads?.progress(padId) ?? -1 }

  // ------------------------------------------------------------------ master

  get isDucked(): boolean {
    return this.duck.active
  }

  /** Ducking manual (segurar): abaixa só o Bus de trilhas (pads seguem em 100%); soltar devolve ao automático. */
  setDuck(active: boolean): void {
    this.changeDuck((d) => d.setManual(active))
  }

  toggleDuck(): void {
    this.changeDuck((d) => d.toggleManual())
  }

  /** Ducking automático: alguém falando numa entrada ao vivo. */
  setAutoDuck(on: boolean): void {
    this.changeDuck((d) => d.setAuto(on))
  }

  /** Aplica a mudança e leva o duckGain ao efetivo (em duckAttack ao abaixar, duckRelease ao subir). */
  private changeDuck(change: (duck: DuckState) => void): void {
    const was = this.duck.active
    const wasAuto = this.duck.auto
    const wasHeld = this.duck.held
    change(this.duck)
    const active = this.duck.active
    const ctx = this.ctx
    const chain = this.chain
    if (active !== was && ctx && chain) {
      const s = this.settings
      rampTo(chain.duckGain.gain, active ? s.duckLevel : 1, active ? s.duckAttack : s.duckRelease, ctx.currentTime)
    }
    if (active !== was || this.duck.auto !== wasAuto || this.duck.held !== wasHeld) this.queueNotify()
  }

  /** Abaixar e parar tudo: fade-out suave em tudo que toca (roteiro + pads). Não mexe no master: a próxima cue sai normal. */
  fadeAll(duration: number = this.settings.fadeAllDuration): void {
    this.cues?.fadeAll(duration)
    this.pads?.fadeAll(duration)
    this.queueNotify()
  }

  /** Abaixar tudo sem parar: as faixas do roteiro no jeito do ajuste; os efeitos saem com fade e param, como no fadeAll. */
  lowerAll(): void {
    const { lowerMode, lowerLevel, fadeAllDuration } = this.settings
    this.cues?.lowerAll(lowerMode, lowerLevel, fadeAllDuration)
    this.pads?.fadeAll(fadeAllDuration)
    this.queueNotify()
  }

  /** Subir tudo: as faixas abaixadas voltam ao volume normal no tempo do Abaixar tudo (as pausadas pelo Abaixar retomam). */
  raiseAll(): void {
    if (this.ctx && this.ctx.state !== 'running') void this.resume()
    this.cues?.raiseAll(this.settings.fadeAllDuration)
    this.queueNotify()
  }

  /** PANIC: para tudo com micro-fade de 20 ms. Barramentos isolados: uma falha não impede o outro. */
  panic(): void {
    try {
      this.cues?.stopAll()
    } catch (err) {
      console.error('[GoStage] panic: roteiro', err)
    }
    try {
      this.pads?.stopAll()
    } catch (err) {
      console.error('[GoStage] panic: pads', err)
    }
    this.preview.stop() // prévia no fone também (nunca lança)
    this.queueNotify()
  }

  /** Canais do roteiro + prévia no fone + vozes de pad soando agora. */
  getActiveCount(): number {
    return (this.cues?.activeCount() ?? 0) + this.preview.activeCount() + (this.pads?.voiceCount() ?? 0)
  }

  /** Medidores pós-limiter, sem alocar. Chame dentro de requestAnimationFrame. */
  readMeters(out: MeterReading): MeterReading {
    if (this.chain) return this.chain.readMeters(out)
    out.rmsL = out.rmsR = out.peakL = out.peakR = out.reductionDb = 0
    out.clip = false
    return out
  }

  // ------------------------------------------------------------------ saída de áudio (escolha e nomes: `outputs`)

  private readonly onStateChange = (): void => {
    const ctx = this.ctx
    if (!ctx) return
    const state = ctx.state as string
    // Suspenso/interrompido por fora (troca de dispositivo, sistema): tenta voltar sozinho.
    if (state === 'suspended' || state === 'interrupted') void ctx.resume().catch(() => undefined)
    this.queueNotify()
  }

  private readonly onContextError = (): void => {
    this.notice('error', 'context', 'Falha no dispositivo de áudio — tentando a saída padrão')
    this.outputs.fallbackToDefault()
    void this.resume()
  }

  // ------------------------------------------------------------------ snapshots e avisos

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener(this.snapshot)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot(): EngineSnapshot {
    return this.snapshot
  }

  notice(level: EngineNotice['level'], scope: EngineNotice['scope'], message: string, refId?: string): void {
    if (!keepsPendingNotice(this.lastNotice, this.snapshot.lastNotice, level)) {
      this.lastNotice = { id: ++this.noticeSeq, at: Date.now(), level, scope, message, refId }
    }
    console.warn(`[GoStage] ${level}: ${message}`)
    this.queueNotify()
  }

  private queueNotify(): void {
    if (this.notifyQueued) return
    this.notifyQueued = true
    queueMicrotask(() => {
      this.notifyQueued = false
      this.snapshot = this.buildSnapshot()
      for (const listener of this.listeners) {
        try {
          listener(this.snapshot)
        } catch (err) {
          console.error('[GoStage] listener', err)
        }
      }
    })
  }

  private buildSnapshot(): EngineSnapshot {
    const { ctx, cues, pads, preview, outputs, inputs, duck, lastNotice } = this
    const activeCount = this.getActiveCount()
    return buildEngineSnapshot({ ctx, cues, pads, preview, outputs, inputs, duckActive: duck.active, duckAuto: duck.auto, duckHeld: duck.held, lastNotice, activeCount })
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => AudioEngine.disposeInstance())
}
