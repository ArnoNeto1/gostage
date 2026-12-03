import { CUT_RAMP, FADER_RAMP, INPUT_MAX_CHANNELS, INPUT_NAME_MAX, INPUT_VOLUME_MAX } from './constants'
import { describeInputError, inputConstraints, listInputDevices } from './inputDevices'
import { computeLevels } from './metering'
import { rampTo } from './ramp'
import { requestDeviceLabels } from './outputDevices'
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

/** Um aparelho aberto: um stream, um source e um splitter, divididos entre os canais dele. */
interface DeviceTap {
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  splitter: ChannelSplitterNode
}

/** Nós de um canal: `splitter → analyser` (mede antes do volume) e `splitter → volume → cut → bus`. */
interface ChannelNodes {
  splitter: ChannelSplitterNode
  analyser: AnalyserNode
  volume: GainNode
  cut: GainNode
  buffer: Float32Array<ArrayBuffer>
}

const METER_FFT = 1024
/** Folga (ms) depois da rampa do Cortar antes de desligar os nós e fechar o aparelho. */
const TEARDOWN_MS = CUT_RAMP * 1000 + 30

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
    this.channels = config.slice(0, INPUT_MAX_CHANNELS).map((c) => ({ ...c, cut: true, connection: 'aguardando', error: null }))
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
    }
    this.notify()
    await this.listInto()
    await this.connectAll()
  }

  /** Solta tudo: fecha os aparelhos e desliga os nós. A configuração fica. */
  detach(): void {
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
    })
    this.changed()
    void this.connectDevice(input.deviceId)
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
    this.closeUnused(oldDevice)
    this.changed()
    void this.connectDevice(deviceId)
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
    await this.listInto()
    this.notify()
  }

  /** Pede a permissão de microfone (o navegador só revela os nomes depois dela). */
  async revealNames(): Promise<boolean> {
    const granted = await requestDeviceLabels()
    await this.refreshDevices()
    return granted
  }

  // ------------------------------------------------------------------ interno

  private find(id: string): InputChannelState | undefined {
    return this.channels.find((c) => c.id === id)
  }

  private async listInto(): Promise<void> {
    try {
      const res = await (this.hooks.listDevices ?? (() => listInputDevices()))()
      this.devices = res.devices
      this.labelsAvailable = res.labelsAvailable
    } catch {
      // Sem lista, os canais ainda abrem pelo id guardado.
    }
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

  /** Abre o aparelho (se preciso) e liga os canais dele. Erro vira estado `erro` + aviso. */
  private async connectAll(): Promise<void> {
    const ids = new Set(this.channels.map((c) => c.deviceId).filter((id) => id !== ''))
    for (const c of this.channels) if (c.deviceId === '') c.connection = 'desconectado'
    await Promise.all([...ids].map((id) => this.connectDevice(id)))
    this.notify()
  }

  private async connectDevice(deviceId: string): Promise<void> {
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
        if (ch.deviceId === deviceId && !this.nodes.has(ch.id)) {
          this.buildNodes(ctx, tap, ch)
          ch.connection = 'ok'
          ch.error = null
        }
      }
    } catch (err) {
      if (this.epoch !== epoch) return
      const reason = describeInputError(err)
      for (const ch of this.channels) {
        if (ch.deviceId !== deviceId || this.nodes.has(ch.id)) continue
        ch.connection = 'erro'
        ch.error = reason
        this.hooks.notice('error', `"${ch.name}": ${reason}`)
      }
    }
    this.notify()
  }

  private async createTap(ctx: AudioContext, deviceId: string, epoch: number): Promise<DeviceTap | null> {
    const stream = await (this.hooks.openStream ?? openDefaultStream)(deviceId)
    const existing = this.taps.get(deviceId)
    // Desligou/recarregou ou todos os canais saíram enquanto abria: devolve o aparelho. Se outro
    // já abriu o mesmo aparelho, fica com o dele e solta este stream.
    if (this.epoch !== epoch || existing || !this.channels.some((c) => c.deviceId === deviceId)) {
      for (const t of stream.getTracks()) t.stop()
      return this.epoch === epoch ? (existing ?? null) : null
    }
    const source = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream })
    const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 })
    source.connect(splitter)
    const tap = { stream, source, splitter }
    this.taps.set(deviceId, tap)
    return tap
  }

  private buildNodes(ctx: AudioContext, tap: DeviceTap, ch: InputChannelState): void {
    const analyser = new AnalyserNode(ctx, { fftSize: METER_FFT })
    const volume = new GainNode(ctx, { gain: ch.volume })
    // Nasce sempre em 0; aberto sobe por rampa (nunca por salto).
    const cut = new GainNode(ctx, { gain: 0 })
    tap.splitter.connect(analyser, ch.channel)
    tap.splitter.connect(volume, ch.channel)
    volume.connect(cut)
    cut.connect(this.bus as AudioNode)
    if (!ch.cut) rampTo(cut.gain, 1, CUT_RAMP, ctx.currentTime)
    this.nodes.set(ch.id, { splitter: tap.splitter, analyser, volume, cut, buffer: new Float32Array(analyser.fftSize) })
  }

  /** Desliga tudo (detach/load): rampa o Cortar de quem soa, depois solta nós e aparelhos. */
  private teardown(): void {
    this.epoch++
    for (const id of this.nodes.keys()) this.dropNodes(id)
    for (const id of this.taps.keys()) this.closeTap(id)
    this.opening.clear()
  }

  /** Tira o canal do grafo sem estalo: Cortar vai a 0 com rampa e só depois os nós se desligam. */
  private dropNodes(id: string): void {
    const n = this.nodes.get(id)
    if (!n) return
    this.nodes.delete(id)
    if (this.ctx) rampTo(n.cut.gain, 0, CUT_RAMP, this.ctx.currentTime)
    this.later(() => {
      n.splitter.disconnect(n.analyser)
      n.splitter.disconnect(n.volume)
      n.analyser.disconnect()
      n.volume.disconnect()
      n.cut.disconnect()
    })
  }

  /** Fecha o aparelho se nenhum canal o usa mais. */
  private closeUnused(deviceId: string): void {
    if (!this.channels.some((c) => c.deviceId === deviceId)) this.closeTap(deviceId)
  }

  /** Fecha o aparelho depois da rampa dos canais que saíram (as trilhas só param então). */
  private closeTap(deviceId: string): void {
    const tap = this.taps.get(deviceId)
    if (!tap) return
    this.taps.delete(deviceId)
    this.later(() => {
      for (const t of tap.stream.getTracks()) t.stop()
      tap.source.disconnect()
      tap.splitter.disconnect()
    })
  }

  private later(fn: () => void): void {
    setTimeout(fn, TEARDOWN_MS)
  }
}

function openDefaultStream(deviceId: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: inputConstraints(deviceId) })
}
