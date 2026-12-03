import { CUT_RAMP, FADER_RAMP, INPUT_MAX_CHANNELS, INPUT_NAME_MAX, INPUT_VOLUME_MAX } from './constants'
import { buildChannelNodes, makeTap, openDefaultStream, releaseChannelNodes, releaseTap, type ChannelNodes, type DeviceTap } from './inputGraph'
import { describeInputError, listInputDevices } from './inputDevices'
import { InputNotices } from './inputNotices'
import { planChannels, planDeviceChange, type ChannelAction } from './inputReconnect'
import { computeLevels } from './metering'
import { rampTo } from './ramp'
import { requestMicPermission, type MicPermission } from './outputDevices'
import type { InputChannelConfig, InputChannelState, InputDevice, InputMeterReading, InputMixerState } from './types'

export interface InputMixerHooks {
  notice(level: 'info' | 'warning' | 'error', message: string): void
  onChange(): void
  /** Abre o aparelho (getUserMedia com `inputConstraints`). Padrão: o do navegador; os testes trocam. */
  openStream?(deviceId: string): Promise<MediaStream>
  listDevices?(): Promise<{ devices: InputDevice[]; labelsAvailable: boolean }>
  /** Fonte do evento `devicechange` (usada no reconhecimento de aparelhos). */
  media?: Pick<MediaDevices, 'addEventListener' | 'removeEventListener'>
}

const cleanName = (name: string): string => name.trim().slice(0, INPUT_NAME_MAX).trim()

/**
 * Mesa de entradas ao vivo (microfone, violão, interface USB) que soma ao som do app no `inputBus`.
 * ```
 * aparelho → source → splitter ─┬→ analyser            (medidor, antes do volume e do Cortar)
 *                               └ (saída = canal) → volumeGain → cutGain → inputBus
 * ```
 * - Nada abre antes de `attach` (precisa do gesto "Ativar o áudio"): `load` e `addChannel` só guardam.
 * - Um stream por aparelho, dividido entre os canais dele; fechado quando o último canal sai.
 * - Na ativação todos os canais começam CORTADOS; o estado cortado nunca vai para a configuração.
 * - Erro de getUserMedia nunca escapa: o canal fica em `erro` e a mesa avisa.
 */
export class InputMixer {
  private channels: InputChannelState[] = []
  private devices: InputDevice[] = []
  private labelsAvailable = false
  /** A última listagem de aparelhos deu certo (sem ela, os canais abrem pelo id guardado). */
  private listOk = false
  private ctx: AudioContext | null = null
  private bus: AudioNode | null = null
  private readonly taps = new Map<string, DeviceTap>()
  private readonly opening = new Map<string, Promise<DeviceTap | null>>()
  private readonly nodes = new Map<string, ChannelNodes>()
  private configListener: ((config: readonly InputChannelConfig[]) => void) | null = null
  private snap: InputMixerState | null = null
  private notifyQueued = false
  private counter = 0
  /** Muda a cada desligar/recarregar: abertura que começou antes de uma troca dessas é descartada. */
  private epoch = 0
  /** Só a última listagem do `devicechange` vale (uma antiga que chega depois é descartada). */
  private listSeq = 0
  private listening: InputMixerHooks['media'] | null = null

  private readonly hooks: InputMixerHooks

  constructor(hooks: InputMixerHooks) {
    this.hooks = hooks
  }

  get snapshot(): InputMixerState {
    this.snap ??= {
      channels: this.channels.map((c) => ({ ...c })),
      devices: this.devices.map((d) => ({ ...d })),
      labelsAvailable: this.labelsAvailable,
    }
    return this.snap
  }

  /** Quem guarda a configuração (sem o estado cortado) é avisado a cada mudança dela. */
  onConfigChange(listener: ((config: readonly InputChannelConfig[]) => void) | null): void {
    this.configListener = listener
  }

  /** Carrega a configuração guardada. Só guarda: o som abre em `attach`. */
  load(config: readonly InputChannelConfig[]): void {
    const live = this.ctx !== null
    if (live) this.teardown() // com a mesa ligada: solta os nós antigos (com rampa) e religa pela nova configuração
    this.channels = config.slice(0, INPUT_MAX_CHANNELS).map((c) => ({ ...c, cut: true, connection: 'aguardando', error: null, deviceChannels: null }))
    this.notify()
    if (live) void this.connectAll()
  }

  // ------------------------------------------------------------------ ciclo de vida

  /** Liga a mesa ao motor (depois do gesto do usuário): abre um stream por aparelho; tudo começa cortado. */
  async attach(ctx: AudioContext, bus: AudioNode): Promise<void> {
    this.detach()
    this.ctx = ctx
    this.bus = bus
    for (const c of this.channels) {
      c.cut = true
      c.connection = 'aguardando'
      c.error = null
      c.deviceChannels = null
    }
    this.notify()
    this.listen()
    const epoch = this.epoch
    await this.listInto()
    if (this.epoch === epoch) await this.connectAll()
  }

  /** Solta tudo: fecha os aparelhos e desliga os nós. A configuração fica. */
  detach(): void {
    this.listening?.removeEventListener('devicechange', this.onDeviceChange)
    this.listening = null
    this.teardown()
    this.ctx = null
    this.bus = null
    for (const c of this.channels) if (c.connection !== 'desconectado') c.connection = 'aguardando'
    this.notify()
  }

  // ------------------------------------------------------------------ canais

  /** Novo canal: volume 1 e CORTADO. Devolve o id, ou null no limite de canais. */
  addChannel(input: { deviceId: string; channel: 0 | 1; name: string }): string | null {
    if (this.channels.length >= INPUT_MAX_CHANNELS) return null
    const device = this.devices.find((d) => d.deviceId === input.deviceId)
    let id: string
    do id = `in-${Date.now().toString(36)}-${++this.counter}`
    while (this.channels.some((c) => c.id === id))
    this.channels.push({
      id,
      deviceId: input.deviceId,
      groupId: device?.groupId ?? '',
      // Nome de reserva ("Entrada N") nunca é guardado: depois serviria para achar o aparelho.
      deviceLabel: device?.named ? device.label : '',
      channel: input.channel === 1 ? 1 : 0,
      name: cleanName(input.name) || `Entrada ${this.channels.length + 1}`,
      volume: 1,
      cut: true,
      connection: 'aguardando',
      error: null,
      deviceChannels: null,
    })
    this.changed()
    void this.connectDevices([input.deviceId])
    return id
  }

  renameChannel(id: string, name: string): void {
    const ch = this.find(id)
    const clean = cleanName(name)
    if (!ch || clean === '') return
    ch.name = clean
    this.changed()
  }

  removeChannel(id: string): void {
    const ch = this.find(id)
    if (!ch) return
    this.dropNodes(id)
    this.channels = this.channels.filter((c) => c.id !== id)
    this.closeUnused(ch.deviceId)
    this.changed()
  }

  /** Liga o canal a outro aparelho/canal mantendo nome e volume; volta CORTADO. */
  swapDevice(id: string, deviceId: string, channel: 0 | 1): void {
    const ch = this.find(id)
    if (!ch) return
    const oldDevice = ch.deviceId
    const device = this.devices.find((d) => d.deviceId === deviceId)
    this.dropNodes(id)
    ch.deviceId = deviceId
    ch.groupId = device?.groupId ?? ''
    ch.deviceLabel = device?.named ? device.label : ''
    ch.channel = channel === 1 ? 1 : 0
    ch.cut = true
    ch.connection = 'aguardando'
    ch.error = null
    ch.deviceChannels = null
    this.closeUnused(oldDevice)
    this.changed()
    void this.connectDevices([deviceId])
  }

  // ------------------------------------------------------------------ controles

  setVolume(id: string, volume: number): void {
    const ch = this.find(id)
    if (!ch || !Number.isFinite(volume)) return
    ch.volume = Math.min(INPUT_VOLUME_MAX, Math.max(0, volume))
    const n = this.nodes.get(id)
    if (n && this.ctx) rampTo(n.volume.gain, ch.volume, FADER_RAMP, this.ctx.currentTime)
    this.changed()
  }

  setCut(id: string, cut: boolean): void {
    if (!this.applyCut(id, cut)) return
    this.notify()
  }

  /** Corta todos os canais (nos dois modos; o PANIC não faz isso). */
  cutAll(): void {
    let any = false
    for (const c of this.channels) any = this.applyCut(c.id, true) || any
    // Defesa: todo nó que soa vai a 0, mesmo que o estado do canal já dissesse "cortado".
    if (this.ctx) for (const n of this.nodes.values()) rampTo(n.cut.gain, 0, CUT_RAMP, this.ctx.currentTime)
    if (any) this.notify()
  }

  /** Lê o nível do canal ANTES do volume e do Cortar. Falso se o canal não está aberto. */
  readMeter(id: string, out: InputMeterReading): boolean {
    const n = this.nodes.get(id)
    if (!n) return false
    n.analyser.getFloatTimeDomainData(n.buffer)
    computeLevels(n.buffer, out)
    return true
  }

  // ------------------------------------------------------------------ aparelhos

  /** Relê a lista de aparelhos para o snapshot. */
  async refreshDevices(): Promise<void> {
    // Com a mesa ligada passa pela mesma reconciliação do `devicechange` (canal desconectado reabre).
    if (this.ctx) await this.syncDevices()
    else await this.listInto()
    this.notify()
  }

  /** Pede a permissão de microfone (o navegador só revela os nomes depois dela) e diz a resposta. */
  async revealNames(): Promise<MicPermission> {
    const permission = await requestMicPermission()
    await this.refreshDevices()
    return permission
  }

  // ------------------------------------------------------------------ interno

  private find(id: string): InputChannelState | undefined {
    return this.channels.find((c) => c.id === id)
  }

  private async list(): Promise<{ devices: InputDevice[]; labelsAvailable: boolean } | null> {
    try {
      return await (this.hooks.listDevices ?? (() => listInputDevices()))()
    } catch {
      return null // sem lista, os canais ainda abrem pelo id guardado
    }
  }

  private async listInto(): Promise<void> {
    const res = await this.list()
    this.listOk = res !== null
    if (!res) return
    this.devices = res.devices
    this.labelsAvailable = res.labelsAvailable
  }

  /** Muda o Cortar de um canal (com rampa se estiver soando). Devolve se algo mudou. */
  private applyCut(id: string, cut: boolean): boolean {
    const ch = this.find(id)
    if (!ch) return false
    const n = this.nodes.get(id)
    if (n && this.ctx) rampTo(n.cut.gain, cut ? 0 : 1, CUT_RAMP, this.ctx.currentTime)
    const mudou = ch.cut !== cut
    ch.cut = cut
    return mudou
  }

  /** Mudança na configuração guardada: avisa quem guarda e a tela, uma vez por chamada pública. */
  private changed(): void {
    this.notify()
    // Campo a campo: o que é só de execução (cut, connection, error, ...) nunca vai para a configuração guardada.
    this.configListener?.(
      this.channels.map((c) => ({
        id: c.id,
        deviceId: c.deviceId,
        groupId: c.groupId,
        deviceLabel: c.deviceLabel,
        channel: c.channel,
        name: c.name,
        volume: c.volume,
      })),
    )
  }

  /** Avisa a tela no fim do turno: um arrastar de fader não a inunda. */
  private notify(): void {
    this.snap = null
    if (this.notifyQueued) return
    this.notifyQueued = true
    queueMicrotask(() => {
      this.notifyQueued = false
      try {
        this.hooks.onChange()
      } catch (err) {
        console.error('[GoStage] entradas', err)
      }
    })
  }

  /** Passo de reconciliação (attach/load): decide canal a canal pela lista e abre os aparelhos de todos. */
  private async connectAll(): Promise<void> {
    const notes = new InputNotices()
    if (this.listOk) this.applyActions(planChannels(this.channels, this.devices), notes)
    notes.flush(this.hooks) // antes de esperar: os erros de abertura chegam ao motor noutro turno
    for (const c of this.channels) if (c.deviceId === '') c.connection = 'desconectado'
    await this.connectDevices(this.channels.filter((c) => c.connection !== 'desconectado').map((c) => c.deviceId), notes)
    this.notify()
  }

  /** Abre os aparelhos de um acontecimento; os que não abrem dão um aviso só, com os canais juntos. */
  private async connectDevices(deviceIds: readonly string[], notes = new InputNotices()): Promise<void> {
    await Promise.all([...new Set(deviceIds)].map((id) => this.connectDevice(id, notes)))
    notes.flush(this.hooks)
  }

  /** Abre o aparelho (se preciso) e liga os canais dele. Erro vira estado `erro` e entra nos avisos do lote. */
  private async connectDevice(deviceId: string, notes: InputNotices): Promise<void> {
    const ctx = this.ctx
    if (!ctx || !this.bus || deviceId === '') return
    const epoch = this.epoch
    try {
      let tap = this.taps.get(deviceId) ?? null
      if (!tap) {
        let pending = this.opening.get(deviceId)
        if (!pending) {
          pending = this.createTap(ctx, deviceId, epoch)
          this.opening.set(deviceId, pending)
        }
        try {
          tap = await pending
        } finally {
          if (this.opening.get(deviceId) === pending) this.opening.delete(deviceId)
        }
      }
      if (!tap || this.epoch !== epoch) return
      for (const ch of this.channels) {
        if (ch.deviceId === deviceId && ch.connection !== 'desconectado' && !this.nodes.has(ch.id)) {
          this.nodes.set(ch.id, buildChannelNodes(ctx, tap, this.bus as AudioNode, ch))
          ch.connection = 'ok'
          ch.error = null
          ch.deviceChannels = tap.channels
        }
      }
    } catch (err) {
      if (this.epoch !== epoch) return
      const reason = describeInputError(err)
      for (const ch of this.channels) {
        if (ch.deviceId !== deviceId || ch.connection === 'desconectado' || this.nodes.has(ch.id)) continue
        ch.connection = 'erro'
        ch.error = reason
        notes.openFailed(ch.name, reason)
      }
    }
    this.notify()
  }

  private async createTap(ctx: AudioContext, deviceId: string, epoch: number): Promise<DeviceTap | null> {
    const stream = await (this.hooks.openStream ?? openDefaultStream)(deviceId)
    const existing = this.taps.get(deviceId)
    // Desligou/recarregou ou todos os canais saíram enquanto abria: devolve o aparelho. Se outro
    // já abriu o mesmo aparelho, fica com o dele e solta este stream.
    if (this.epoch !== epoch || existing || !this.channels.some((c) => c.deviceId === deviceId && c.connection !== 'desconectado')) {
      for (const t of stream.getTracks()) t.stop()
      return this.epoch === epoch ? (existing ?? null) : null
    }
    const tap = makeTap(ctx, stream)
    this.taps.set(deviceId, tap)
    // Cabo puxado: a trilha termina (com ou sem `devicechange`).
    for (const t of stream.getTracks()) t.addEventListener('ended', () => this.onEnded(deviceId, tap))
    return tap
  }

  /** Desliga tudo (detach/load): rampa o Cortar de quem soa, depois solta nós e aparelhos. */
  private teardown(): void {
    this.epoch++
    for (const id of this.nodes.keys()) this.dropNodes(id)
    for (const id of this.taps.keys()) this.closeTap(id)
    this.opening.clear()
  }

  /** Tira o canal do grafo sem estalo (ver `releaseChannelNodes`). */
  private dropNodes(id: string): void {
    const n = this.nodes.get(id)
    if (!n) return
    this.nodes.delete(id)
    releaseChannelNodes(n, this.ctx)
  }

  /** Fecha o aparelho se nenhum canal ligado o usa mais (canal desconectado não segura o aparelho). */
  private closeUnused(deviceId: string): void {
    if (!this.channels.some((c) => c.deviceId === deviceId && c.connection !== 'desconectado')) this.closeTap(deviceId)
  }

  /** Fecha o aparelho depois da rampa dos canais que saíram (ver `releaseTap`). */
  private closeTap(deviceId: string): void {
    const tap = this.taps.get(deviceId)
    if (!tap) return
    this.taps.delete(deviceId)
    releaseTap(tap)
  }

  // ------------------------------------------------------------------ reconhecer aparelhos

  private listen(): void {
    const media = this.hooks.media ?? (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined)
    media?.addEventListener('devicechange', this.onDeviceChange)
    this.listening = media ?? null
  }

  private readonly onDeviceChange = (): void => {
    void this.syncDevices()
  }

  /** `devicechange`: relê a lista e decide, canal a canal, o que sumiu, voltou ou é novo. */
  private async syncDevices(): Promise<void> {
    const epoch = this.epoch
    const seq = ++this.listSeq
    const res = await this.list()
    if (!res || this.epoch !== epoch || this.listSeq !== seq || !this.ctx) return
    const before = this.devices
    const listed = this.listOk
    this.devices = res.devices
    this.labelsAvailable = res.labelsAvailable
    this.listOk = true
    const plan = planDeviceChange(this.channels, before, res.devices)
    const notes = new InputNotices()
    const back = this.applyActions(plan.actions, notes)
    notes.flush(this.hooks)
    if (listed) for (const d of plan.available) this.hooks.notice('info', `Entrada disponível: ${d.label}`)
    await this.reconnect(back, epoch, notes)
  }

  /** Reabre os aparelhos dos canais e avisa "reconectada" de quem voltou ao ar (um aviso, nomes juntos). */
  private async reconnect(ids: string[], epoch: number, notes: InputNotices): Promise<void> {
    await this.connectDevices(ids.map((id) => this.find(id)?.deviceId ?? ''), notes)
    if (this.epoch !== epoch) return
    for (const id of ids) {
      const ch = this.find(id)
      if (ch?.connection === 'ok') notes.reconnected(ch.name)
    }
    notes.flush(this.hooks)
  }

  /** Aplica a decisão e devolve os canais a reabrir. Sem aparelho: desconectado, sem pedir o microfone. */
  private applyActions(actions: ChannelAction[], notes: InputNotices): string[] {
    const back: string[] = []
    let moved = false
    for (const a of actions) {
      const ch = this.find(a.id)
      if (!ch) continue
      if (a.kind === 'missing') this.markGone(ch, notes)
      else {
        if (a.kind === 'rebind') {
          this.rebind(ch, a.deviceId, a.groupId)
          moved = true
        } else ch.connection = 'aguardando' // o mesmo id voltou: mantém volume e Cortar
        back.push(ch.id)
      }
    }
    if (moved) this.changed()
    else this.notify()
    return back
  }

  /** O aparelho do canal sumiu: tira os nós e avisa uma vez (a marca é o próprio estado `desconectado`). */
  private markGone(ch: InputChannelState, notes: InputNotices): void {
    if (ch.connection === 'desconectado') return
    this.dropNodes(ch.id)
    ch.connection = 'desconectado'
    ch.error = null
    ch.deviceChannels = null
    this.closeUnused(ch.deviceId)
    notes.disconnected(ch.name)
  }

  /** Voltou com id novo: liga ao id novo e volta CORTADO (quem chama avisa a configuração). */
  private rebind(ch: InputChannelState, deviceId: string, groupId: string): void {
    const old = ch.deviceId
    this.dropNodes(ch.id)
    ch.deviceId = deviceId
    ch.groupId = groupId
    ch.cut = true
    ch.connection = 'aguardando'
    ch.error = null
    ch.deviceChannels = null
    this.closeUnused(old)
  }

  private onEnded(deviceId: string, tap: DeviceTap): void {
    if (this.taps.get(deviceId) !== tap) return
    const notes = new InputNotices()
    for (const ch of this.channels) if (ch.deviceId === deviceId) this.markGone(ch, notes)
    notes.flush(this.hooks)
    this.notify()
  }
}
