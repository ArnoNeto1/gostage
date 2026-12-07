import type { Cue, EqBands } from '../domain/types'
import type { AssetRegistry } from './AssetRegistry'
import { FADER_RAMP, MICRO_FADE, WATCHDOG_MS } from './constants'
import type { CueChannel } from './CueChannel'
import { CuePlayer } from './CuePlayer'
import {
  buildPreviewCue,
  isPreviewId,
  previewRoute,
  previewSinkId,
  sanitizePreviewDevice,
  sanitizePreviewVolume,
  turnPreview,
  type TurnPreview,
} from './decisions'
import { applySinkId, supportsSinkSelection } from './outputDevices'
import { rampTo } from './ramp'
import type { ChannelInfo, ChannelTiming, EngineNotice, OutputState, PreviewPart, PreviewState } from './types'

/** Sem prévia tocando no fone por este tempo, o contexto dele é fechado (ms). */
const IDLE_RELEASE_MS = 20_000
/** "Ouvir a volta" sem a volta até este tanto (s) depois do fim do trecho (não deveria acontecer): para. */
const TURN_MISSED = 0.5

/** Avisos do fone: `who` é o nome do aparelho, ou "O fone da prévia" quando não se sabe o nome. */
const unavailableNotice = (who: string): string =>
  `${who} não está ligado. A prévia não toca até ele voltar. Reconecte-o ou troque em Ajustes de áudio.`
const stoppedNotice = (who: string): string => `${who} foi desligado. A prévia parou e não vai para as caixas do evento.`
const failedNotice = (who: string): string => `${who} falhou. A prévia parou e não vai para as caixas do evento.`
const reconnectedNotice = (who: string): string => `${who} voltou.`
const UNNAMED = 'O fone da prévia'
const OPEN_FAILED = 'Não foi possível abrir o fone da prévia'
const UNSUPPORTED =
  'Este navegador não toca a prévia no fone. Use o Chrome ou o Edge, ou escolha "Mesmas caixas do evento".'

export interface PreviewOutputHooks {
  /** Contexto e roteiro do evento (rota "mesmas caixas"); `null` com o motor desligado. */
  main(): { ctx: AudioContext; player: CuePlayer } | null
  /** Retoma o contexto do evento (rota "mesmas caixas"). */
  resumeMain(): void
  /** Saídas conhecidas: a mesma lista do seletor da saída principal. */
  outputs(): OutputState
  onChange(): void
  notice(level: EngineNotice['level'], scope: EngineNotice['scope'], message: string, refId?: string): void
}

/** "Ouvir a volta" tocando: o canal, quem o toca, o fim do trecho e onde parar depois da volta. */
interface TurnWatch {
  readonly player: CuePlayer
  readonly id: string
  readonly end: number
  readonly stopAt: number
  /** A repetição já acabou (depois da primeira volta). */
  exited: boolean
}

/** O fone aberto: AudioContext próprio, com o setSinkId já confirmado. */
interface Phones {
  readonly ctx: AudioContext
  /** Volume da prévia: CuePlayer → gain → saída do fone (sem Geral, MICROFONE nem limitador do evento). */
  readonly gain: GainNode
  readonly player: CuePlayer
  readonly deviceId: string
  readonly watchdog: ReturnType<typeof setInterval>
}

/**
 * Prévia do editor ("Ouvir o começo/o final/a volta"). Sem fone escolhido, toca no roteiro do evento, como
 * sempre. Com fone (PFL), toca num SEGUNDO AudioContext com setSinkId(fone), aberto sob demanda (o
 * clique em "Ouvir" é o gesto do usuário) e fechado quando fica ocioso.
 * Segurança: com fone escolhido, a prévia nunca cai na saída padrão (seria o público ouvindo). Fone
 * ausente ou com falha deixa a prévia indisponível, com aviso, até ele voltar ou a escolha mudar.
 */
export class PreviewOutput {
  private readonly registry: AssetRegistry
  private readonly hooks: PreviewOutputHooks
  private readonly supported = supportsSinkSelection()
  /** Nomes vistos na lista de saídas (o fone some da lista ao ser desligado; o nome fica para o aviso). */
  private readonly labels = new Map<string, string>()
  /** Último nome salvo do fone escolhido (vale quando a lista nunca o mostrou nesta sessão). */
  private savedLabel = ''
  private state: PreviewState = { deviceId: '', volume: 1, missing: false, route: 'main' }
  private phones: Phones | null = null
  private opening: { deviceId: string; promise: Promise<Phones | null> } | null = null
  /** O fone não está na lista de saídas (só vale com os nomes revelados). */
  private absent = false
  /** Cada pedido ganha um número: parar ou pedir outra prévia invalida a que ainda abre o fone. */
  private request = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  /** "Ouvir a volta" em andamento (`null` = nenhuma). */
  private turn: TurnWatch | null = null

  constructor(registry: AssetRegistry, hooks: PreviewOutputHooks) {
    this.registry = registry
    this.hooks = hooks
  }

  get snapshot(): PreviewState {
    return this.state
  }

  /** Escolhe o fone ('' = mesmas caixas do evento). Para a prévia e fecha o fone anterior. */
  setDevice(deviceId: string, savedLabel = ''): void {
    const next = sanitizePreviewDevice(deviceId)
    this.savedLabel = savedLabel
    this.rememberLabels()
    if (next === this.state.deviceId && !this.state.missing) return
    this.stop()
    this.release()
    this.absent = false
    this.update({ deviceId: next, missing: false })
    this.syncDevices()
  }

  /** Nome do aparelho na lista de saídas conhecida ('' se não consta ou se os nomes estão escondidos). */
  knownLabel(deviceId: string): string {
    this.rememberLabels()
    return this.labels.get(previewSinkId(deviceId)) ?? ''
  }

  private rememberLabels(): void {
    const { devices, labelsAvailable } = this.hooks.outputs()
    if (!labelsAvailable) return
    for (const d of devices) if (d.deviceId !== '') this.labels.set(d.deviceId, d.label)
  }

  /** O fone escolhido, para os avisos: nome da lista, ou o último salvo, ou "O fone da prévia". */
  private who(): string {
    return this.labels.get(previewSinkId(this.state.deviceId)) || this.savedLabel || UNNAMED
  }

  /** Volume da prévia no fone (0–1); com rampa se estiver soando. */
  setVolume(volume: number): void {
    const next = sanitizePreviewVolume(volume)
    if (next === this.state.volume) return
    const phones = this.phones
    if (phones) rampTo(phones.gain.gain, next, FADER_RAMP, phones.ctx.currentTime, FADER_RAMP)
    this.update({ volume: next })
  }

  /**
   * Toca a prévia (substitui a anterior): o começo ou o final do trecho, a volta do Repetir trecho
   * ('turn'), ou a partir de um ponto do arquivo (`part` numérico, clique na forma de onda). No fone, só
   * depois do setSinkId confirmado: se o fone não abre, a prévia não toca e o operador é avisado.
   * Retorna o id do canal, ou `null` (também para 'turn' sem trecho válido).
   */
  async play(cue: Cue, part: PreviewPart, seconds: number): Promise<string | null> {
    const main = this.hooks.main()
    if (!main) {
      this.hooks.notice('error', 'context', 'Ative o áudio antes de ouvir a prévia', cue.id)
      return null
    }
    if (!cue.assetId) return null
    this.stop()
    const duration = this.registry.getDuration(cue.assetId)
    const turn = part === 'turn' ? turnPreview(cue, duration) : null
    if (part === 'turn' && !turn) return null
    const preview = buildPreviewCue(cue, part, seconds, duration)
    if (this.state.route === 'main') {
      if (main.ctx.state !== 'running') this.hooks.resumeMain()
      return this.start(main.player, preview, turn)
    }
    if (!this.supported || this.absent) {
      this.hooks.notice('error', 'output', this.supported ? unavailableNotice(this.who()) : UNSUPPORTED, cue.id)
      return null
    }
    const request = ++this.request
    const phones = await this.openPhones()
    // PARAR TUDO, outra prévia ou troca de fone enquanto o fone abria: esta não toca mais.
    if (!phones || phones !== this.phones || request !== this.request) return null
    this.cancelIdleRelease()
    if (phones.ctx.state !== 'running') void phones.ctx.resume().catch(() => undefined)
    const id = this.start(phones.player, { ...preview, name: `Prévia no fone: ${cue.name}` }, turn)
    // Não tocou (áudio fora do registro): o fone continua ocioso e fecha no tempo de sempre — senão o
    // segundo AudioContext ficaria aberto até a próxima prévia.
    if (id === null) this.scheduleIdleRelease()
    return id
  }

  /** Para a prévia nas duas rotas (micro-fade) e desiste da que ainda abre o fone. Nunca lança. */
  stop(): void {
    this.request++
    this.turn = null
    try {
      this.hooks.main()?.player.stopMatching(isPreviewId)
    } catch (err) {
      console.error('[GoStage] prévia: caixas do evento', err)
    }
    try {
      this.phones?.player.stopAll()
    } catch (err) {
      console.error('[GoStage] prévia: fone', err)
    }
  }

  /**
   * Vigia de "Ouvir a volta" (no vigia do roteiro e no do fone, a cada ~20 ms): depois da primeira volta a
   * repetição acaba (uma volta só, mesmo num trecho curto, que passaria de novo pelo fim antes do ponto de
   * parar) e a prévia para em `stopAt`, com a saída gradual dela acabando nele. Sem a volta até passar do
   * fim do trecho (não deveria acontecer), para ali: a prévia nunca segue tocando sozinha.
   */
  tick(): void {
    const turn = this.turn
    if (!turn) return
    const channel = turn.player.get(turn.id)
    if (!channel?.isActive) {
      this.turn = null
      return
    }
    const position = channel.readPosition()
    // Durante a busca (a volta de reserva) a posição ainda pode ser a de antes da volta.
    if (position === null || channel.seeking) return
    const turned = channel.vampTurns > 0
    if (turned && !turn.exited) {
      turn.exited = true
      channel.exitVamp()
    }
    const fade = channel.fadeOutDefault
    if (position < (turned ? turn.stopAt - fade : turn.end + TURN_MISSED)) return
    this.turn = null
    channel.fadeOut(fade)
  }

  /**
   * A lista de saídas mudou (fone ou USB plugado/desplugado, nomes revelados). Fone escolhido sumiu:
   * para a prévia na hora e avisa; voltou: libera. Sem os nomes a lista do navegador não é
   * confiável — aí quem descobre é o setSinkId, no próximo "Ouvir".
   */
  syncDevices(): void {
    const { deviceId, missing } = this.state
    const sinkId = previewSinkId(deviceId)
    this.rememberLabels()
    // Mesmas caixas, ou a saída padrão do sistema (sempre existe): nada a conferir.
    if (deviceId === '' || sinkId === '' || this.disposed) return
    const { devices, labelsAvailable } = this.hooks.outputs()
    if (!labelsAvailable) return
    if (!devices.some((d) => d.deviceId === sinkId)) {
      this.absent = true
      if (!missing) this.markMissing(this.activeCount() > 0 ? stoppedNotice(this.who()) : unavailableNotice(this.who()))
    } else if (this.absent) {
      this.absent = false
      if (missing) {
        this.update({ missing: false })
        this.hooks.notice('warning', 'output', reconnectedNotice(this.who()))
      }
    }
  }

  /** Canal da prévia no fone (os ids de canal são únicos também entre os dois contextos). */
  get(id: string): CueChannel | undefined {
    return this.phones?.player.get(id)
  }

  readTiming(id: string, out: ChannelTiming): boolean {
    return this.phones?.player.readTiming(id, out) ?? false
  }

  /** Posição (s) da prévia desta faixa no fone — para "Marcar aqui". `null` se não toca no fone. */
  positionOf(cueId: string): number | null {
    return this.phones?.player.positionOf(cueId) ?? null
  }

  infos(): ChannelInfo[] {
    return this.phones?.player.infos() ?? []
  }

  activeCount(): number {
    return this.phones?.player.activeCount() ?? 0
  }

  /** "Nivelar o volume das músicas" mudou: a prévia no fone acompanha, em rampa. */
  refreshLeveling(): void {
    this.phones?.player.refreshLeveling()
  }

  /** Equalizador da faixa mudou no editor: a prévia dela no fone acompanha, em rampa. */
  setCueEq(cueId: string, eq: EqBands): void {
    this.phones?.player.setCueEq(cueId, eq)
  }

  /** Descarte do motor (HMR/testes): fecha o fone na hora. */
  dispose(): void {
    this.disposed = true
    this.request++
    this.release(true)
  }

  // ------------------------------------------------------------------ interno

  /** Toca a prévia num dos dois roteiros; "Ouvir a volta" abre perto do fim do trecho e fica no vigia até parar. */
  private start(player: CuePlayer, preview: Cue, turn: TurnPreview | null): string | null {
    const id = turn ? player.play(preview, undefined, turn.from) : player.play(preview)
    if (turn && id !== null) this.turn = { player, id, end: turn.end, stopAt: turn.stopAt, exited: false }
    return id
  }

  /** Fone aberto para a escolha atual (reaproveita o contexto enquanto ele está aberto). */
  private openPhones(): Promise<Phones | null> {
    const deviceId = this.state.deviceId
    if (this.phones?.deviceId === deviceId) return Promise.resolve(this.phones)
    let opening = this.opening
    if (opening?.deviceId !== deviceId) {
      const promise: Promise<Phones | null> = this.createPhones(deviceId).finally(() => {
        if (this.opening?.promise === promise) this.opening = null
      })
      opening = { deviceId, promise }
      this.opening = opening
    }
    return opening.promise
  }

  /** Abre um AudioContext no fone. Nada é ligado nele antes de o setSinkId confirmar a saída. */
  private async createPhones(deviceId: string): Promise<Phones | null> {
    this.release()
    let ctx: AudioContext
    try {
      // Criado ainda dentro do clique em "Ouvir" (gesto do usuário): já nasce rodando.
      ctx = new AudioContext({ latencyHint: 'interactive' })
    } catch (err) {
      console.warn('[GoStage] prévia: contexto do fone', err)
      this.hooks.notice('error', 'output', OPEN_FAILED)
      return null
    }
    const sinkId = previewSinkId(deviceId)
    try {
      await applySinkId(ctx, sinkId)
      // Confere onde o contexto ficou (quando o navegador informa): só toca se for mesmo o fone.
      const actual = (ctx as AudioContext & { sinkId?: unknown }).sinkId
      if (typeof actual === 'string' && actual !== sinkId) throw new Error(`o contexto ficou na saída "${actual}"`)
    } catch (err) {
      void ctx.close().catch(() => undefined)
      console.warn('[GoStage] prévia: fone indisponível', err)
      if (deviceId === this.state.deviceId && !this.disposed) this.markMissing(unavailableNotice(this.who()))
      return null
    }
    if (deviceId !== this.state.deviceId || this.absent || this.disposed) {
      // A escolha mudou, o fone sumiu da lista ou o motor foi descartado enquanto o fone abria.
      void ctx.close().catch(() => undefined)
      return null
    }
    const gain = new GainNode(ctx, {
      gain: this.state.volume,
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    })
    gain.connect(ctx.destination)
    const player: CuePlayer = new CuePlayer({
      ctx,
      output: gain,
      registry: this.registry,
      loopCrossfade: () => 0, // a prévia nunca repete
      onChange: () => this.onPlayerChange(player),
      notice: (level, message, refId) => this.hooks.notice(level, 'cue', message, refId),
      onFollowDue: () => undefined, // a prévia nunca emenda
      onFollowCommitted: () => undefined,
    })
    ctx.addEventListener('error', this.onContextError)
    ctx.addEventListener('statechange', this.onStateChange)
    const watchdog = setInterval(() => {
      player.tick(ctx.currentTime)
      this.tick()
    }, WATCHDOG_MS)
    const phones: Phones = { ctx, gain, player, deviceId, watchdog }
    this.phones = phones
    this.scheduleIdleRelease()
    if (this.state.missing) {
      this.update({ missing: false })
      this.hooks.notice('warning', 'output', reconnectedNotice(this.who()))
    } else {
      this.hooks.onChange()
    }
    return phones
  }

  /** Fone sumiu ou falhou: para a prévia na hora, fecha o contexto dele e avisa. */
  private markMissing(message: string): void {
    this.request++
    this.release()
    if (!this.state.missing) this.update({ missing: true })
    this.hooks.notice('error', 'output', message)
  }

  /**
   * Fecha o fone: a saída dele desce em 20 ms (sem estalo, nem no fone) e só então canais e
   * contexto são descartados. `immediate` (descarte do motor, contexto já fechado) fecha na hora.
   */
  private release(immediate = false): void {
    this.cancelIdleRelease()
    const phones = this.phones
    if (!phones) return
    this.phones = null
    clearInterval(phones.watchdog)
    phones.ctx.removeEventListener('error', this.onContextError)
    phones.ctx.removeEventListener('statechange', this.onStateChange)
    const close = (): void => {
      phones.player.dispose()
      phones.gain.disconnect()
      void phones.ctx.close().catch(() => undefined)
    }
    if (immediate || phones.ctx.state === 'closed') {
      close()
    } else {
      const now = phones.ctx.currentTime
      setTimeout(close, (rampTo(phones.gain.gain, 0, MICRO_FADE, now) - now) * 1000 + 30)
    }
    this.hooks.onChange()
  }

  private onPlayerChange(player: CuePlayer): void {
    if (this.phones?.player === player && player.activeCount() === 0) this.scheduleIdleRelease()
    this.hooks.onChange()
  }

  /** Fone ocioso: fecha o contexto depois de um tempo (outro "Ouvir" logo em seguida reaproveita). */
  private scheduleIdleRelease(): void {
    if (this.idleTimer !== null) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.activeCount() === 0) this.release()
    }, IDLE_RELEASE_MS)
  }

  private cancelIdleRelease(): void {
    if (this.idleTimer === null) return
    clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private update(patch: Partial<PreviewState>): void {
    const next = { ...this.state, ...patch }
    this.state = { ...next, route: previewRoute(next.deviceId, this.supported, next.missing) }
    this.hooks.onChange()
  }

  /** Erro no contexto do fone (dispositivo falhou ou sumiu): para tudo nele, nunca tenta a saída padrão. */
  private readonly onContextError = (): void => {
    this.markMissing(this.activeCount() > 0 ? failedNotice(this.who()) : unavailableNotice(this.who()))
  }

  /** Contexto do fone fechado por fora (sistema, driver): descarta; o próximo "Ouvir" abre outro. */
  private readonly onStateChange = (): void => {
    if (this.phones?.ctx.state === 'closed') this.release(true)
    this.hooks.onChange()
  }
}
