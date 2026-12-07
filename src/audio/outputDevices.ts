import { resolveOutputId } from './decisions'
import type { EngineNotice, OutputDevice, OutputState } from './types'

type SinkCapableContext = AudioContext & { setSinkId?: (sinkId: string) => Promise<void> }

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** `AudioContext.setSinkId` existe? (Chrome/Edge 110+.) */
export function supportsSinkSelection(): boolean {
  return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
}

export async function listOutputDevices(): Promise<{ devices: OutputDevice[]; labelsAvailable: boolean }> {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!media?.enumerateDevices) return { devices: [], labelsAvailable: false }
  const outputs = (await media.enumerateDevices()).filter((d) => d.kind === 'audiooutput')
  const labelsAvailable = outputs.some((d) => d.label !== '')
  const devices: OutputDevice[] = []
  const seen = new Set<string>()
  outputs.forEach((d, i) => {
    // 'default' do Chrome = saída padrão do sistema, representada por ''.
    const id = d.deviceId === 'default' ? '' : d.deviceId
    if (seen.has(id)) return
    seen.add(id)
    devices.push({
      deviceId: id,
      label: d.label || (id === '' ? 'Padrão do sistema' : `Saída ${i + 1}`),
      // Para achar o aparelho por trás do apelido "Padrão - X" (ver resolveOutputId).
      groupId: typeof d.groupId === 'string' ? d.groupId : '',
    })
  })
  if (!seen.has('')) devices.unshift({ deviceId: '', label: 'Padrão do sistema', groupId: '' })
  return { devices, labelsAvailable }
}

/** Resposta ao pedido de microfone: dada, negada, ou não há aparelho de entrada (nada a permitir). */
export type MicPermission = 'granted' | 'denied' | 'missing'

/**
 * Pede a permissão de microfone para o navegador revelar os nomes dos aparelhos (saídas e
 * entradas). Nada é gravado: as trilhas são encerradas na hora.
 */
export async function requestMicPermission(): Promise<MicPermission> {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!media?.getUserMedia) return 'denied'
  try {
    const stream = await media.getUserMedia({ audio: true })
    for (const track of stream.getTracks()) track.stop()
    return 'granted'
  } catch (err) {
    return (err as { name?: unknown } | null)?.name === 'NotFoundError' ? 'missing' : 'denied'
  }
}

/** Pede a permissão de microfone para revelar os nomes das saídas (ver `requestMicPermission`). */
export async function requestDeviceLabels(): Promise<boolean> {
  return (await requestMicPermission()) === 'granted'
}

/** Direciona o AudioContext para uma saída ('' = padrão do sistema). */
export async function applySinkId(ctx: AudioContext, deviceId: string): Promise<void> {
  const target = ctx as SinkCapableContext
  if (typeof target.setSinkId !== 'function') {
    throw new Error('Este navegador não permite escolher a saída de áudio')
  }
  await target.setSinkId(deviceId)
}

const WINDOWS_DEFAULT = 'Tocando na saída padrão do Windows.'

/** Avisos da saída principal; `name` é o nome do aparelho ('' = não se sabe). Nada do texto técnico do erro. */
export const outputUnavailableNotice = (name: string): string =>
  `${name ? `${name} não está ligado.` : 'A saída escolhida não está ligada.'} ${WINDOWS_DEFAULT}`
export const outputGoneNotice = (name: string): string =>
  `${name ? `${name} foi desligado.` : 'A saída escolhida foi desligada.'} ${WINDOWS_DEFAULT}`
export const outputBackNotice = (name: string): string => (name ? `${name} voltou.` : 'A saída escolhida voltou.')

export interface OutputRouterHooks {
  getContext(): AudioContext | null
  onChange(): void
  notice(level: EngineNotice['level'], message: string): void
}

/**
 * Escolha da saída de áudio (P2, HDMI, interface USB) com fallback seguro: se a saída
 * escolhida sumir no meio do evento, o som cai na padrão (com aviso) e volta quando ela reaparece.
 * "Padrão do sistema" ('') fixa o aparelho real na ativação: plugar um microfone ou interface USB
 * (que vira a padrão do Windows) não leva as músicas embora; só avisa.
 */
export class OutputRouter {
  private state: OutputState
  private readonly hooks: OutputRouterHooks
  private listening = false
  /** Padrão do Windows que já gerou aviso (para não repetir a cada devicechange). */
  private warnedDefault = ''
  /** Aparelho fixado (escolha '') que sumiu ou falhou: o som volta a ele quando reaparecer. */
  private lostPin = ''
  /** Geração da última decisão de saída: conclusão de uma decisão velha nunca sobrescreve a mais nova. */
  private gen = 0
  /**
   * Geração da volta ao fixado em curso (0 = nenhuma): um `error` do contexto nesse intervalo não a
   * cancela. Guarda a dona: a volta mais velha, ao terminar, não solta a guarda da mais nova.
   */
  private returning = 0
  /** Nomes vistos na lista de saídas (o aparelho some da lista ao ser desligado; o nome fica para o aviso). */
  private readonly labels = new Map<string, string>()
  /** Último nome salvo da saída escolhida (vale quando a lista nunca a mostrou nesta sessão). */
  private savedLabel = ''

  constructor(hooks: OutputRouterHooks) {
    this.hooks = hooks
    this.state = { supported: supportsSinkSelection(), deviceId: '', activeDeviceId: '', devices: [], labelsAvailable: false, missing: false }
  }

  get snapshot(): OutputState {
    return this.state
  }

  /** Na ativação do motor: escuta trocas de dispositivo e aplica a saída preferida. */
  async attach(): Promise<void> {
    if (!this.listening) {
      navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange)
      this.listening = true
    }
    await this.apply(this.state.deviceId)
    await this.refresh()
  }

  detach(): void {
    if (!this.listening) return
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange)
    this.listening = false
  }

  /**
   * Define a saída ('' = padrão). Aplicada já, se o motor estiver ativo; senão, na ativação.
   * `savedLabel`: o nome salvo junto do id, para o aviso quando o aparelho não está na lista.
   */
  async select(deviceId: string, savedLabel = ''): Promise<boolean> {
    this.savedLabel = savedLabel
    this.warnedDefault = ''
    this.lostPin = ''
    this.gen++
    // Padrão: o fixado antigo não vale mais; um devicechange durante o apply não decide por ele.
    this.update(deviceId === '' ? { deviceId, missing: false, activeDeviceId: '' } : { deviceId, missing: false })
    return this.hooks.getContext() ? this.apply(deviceId) : true
  }

  async refresh(): Promise<void> {
    try {
      const { devices, labelsAvailable } = await listOutputDevices()
      if (labelsAvailable) for (const d of devices) if (d.deviceId !== '') this.labels.set(d.deviceId, d.label)
      this.update({ devices, labelsAvailable })
    } catch {
      // enumerateDevices indisponível
    }
  }

  /** Nome do aparelho na lista conhecida ('' se não consta ou se os nomes estão escondidos). */
  knownLabel(deviceId: string): string {
    return this.labels.get(deviceId) ?? ''
  }

  /** Nome para os avisos: o da lista (ou visto nela antes), senão o último salvo da escolha atual. */
  private nameOf(deviceId: string): string {
    if (deviceId === '') return ''
    return this.labels.get(deviceId) ?? (deviceId === this.state.deviceId ? this.savedLabel : '')
  }

  async revealNames(): Promise<boolean> {
    const granted = await requestDeviceLabels()
    await this.refresh()
    return granted
  }

  /** Falha do dispositivo (evento `error` do AudioContext): tenta a saída padrão e guarda o fixado para voltar. */
  fallbackToDefault(): void {
    const ctx = this.hooks.getContext()
    const { deviceId, activeDeviceId, supported } = this.state
    if (!ctx || !supported) return
    if (deviceId) {
      this.gen++
      this.update({ activeDeviceId: '' })
      void applySinkId(ctx, '').catch(() => undefined)
      return
    }
    // Já com um fixado perdido: o aparelho de reserva também falhou; o fixado original segue guardado.
    const lost = this.lostPin
    // Sem fixado conhecido (ex.: apply('') da ativação ainda em curso): nada a desfazer, e o apply segue.
    if (!lost && !activeDeviceId) return
    // Volta ao fixado em andamento, ou já na padrão do sistema com o fixado guardado: nada a refazer.
    if (lost && (this.returning || !activeDeviceId)) return
    const g = ++this.gen
    let next = ''
    if (!lost) {
      // A lista ainda pode apontar o próprio aparelho que falhou como padrão: aí vale o '' do sistema.
      const resolved = this.pinnedDefault()
      next = resolved === activeDeviceId ? '' : resolved
      this.lostPin = activeDeviceId
    }
    this.update({ activeDeviceId: next, missing: true })
    void applySinkId(ctx, next).catch(() => {
      if (g === this.gen) this.update({ activeDeviceId: '' })
    })
  }

  private async apply(deviceId: string): Promise<boolean> {
    const ctx = this.hooks.getContext()
    if (!ctx) return false
    if (!this.state.supported) {
      if (deviceId) this.hooks.notice('warning', 'Este navegador não permite escolher a saída; usando a padrão do sistema')
      return false
    }
    const g = ++this.gen
    // Padrão do sistema: troca o apelido pelo aparelho real (sem nomes, segue o '' de sempre).
    let target = deviceId
    if (deviceId === '') {
      await this.refresh()
      if (g !== this.gen) return false
      target = this.pinnedDefault()
    }
    try {
      await applySinkId(ctx, target)
      if (g !== this.gen) return false
      if (deviceId === '') this.lostPin = ''
      this.update(deviceId === '' ? { activeDeviceId: target, missing: false } : { activeDeviceId: target })
      return true
    } catch (err) {
      if (g !== this.gen) return false
      console.warn('[GoStage] saída de áudio indisponível', errorMessage(err))
      const failed = target || deviceId
      if (failed && !this.nameOf(failed)) {
        await this.refresh() // a lista pode ter o nome ainda não lido
        if (g !== this.gen) return false
      }
      this.hooks.notice('error', outputUnavailableNotice(this.nameOf(failed)))
      try {
        await applySinkId(ctx, '')
      } catch {
        // segue na saída atual
      }
      if (g !== this.gen) return false
      this.update({ missing: deviceId !== '', activeDeviceId: '' })
      return false
    }
  }

  /** Aparelho real por trás da padrão do sistema agora; '' se não dá para saber (nomes escondidos, empate). */
  private pinnedDefault(): string {
    const id = resolveOutputId('', this.state.devices)
    return id === 'default' ? '' : id
  }

  private labelOf(deviceId: string): string {
    return this.state.devices.find((d) => d.deviceId === deviceId)?.label ?? deviceId
  }

  private readonly onDeviceChange = (): void => {
    void this.handleDeviceChange()
  }

  private async handleDeviceChange(): Promise<void> {
    await this.refresh()
    const ctx = this.hooks.getContext()
    const { deviceId, devices, labelsAvailable, missing, supported } = this.state
    if (!ctx || !labelsAvailable || !supported) return
    if (!deviceId) {
      await this.handleDefaultChange(ctx)
      return
    }
    const present = devices.some((d) => d.deviceId === deviceId)
    if (!present && !missing) {
      this.update({ missing: true })
      this.hooks.notice('error', outputGoneNotice(this.nameOf(deviceId)))
      try {
        await applySinkId(ctx, '')
      } catch {
        // segue na saída atual
      }
    } else if (present && missing) {
      try {
        await applySinkId(ctx, deviceId)
        this.update({ missing: false })
        this.hooks.notice('warning', outputBackNotice(this.nameOf(deviceId)))
      } catch {
        // continua na padrão
      }
    }
  }

  /** Escolha "Padrão do sistema" fixada num aparelho: troca da padrão só avisa; aparelho que sumiu cai na nova padrão e volta ao reaparecer. */
  private async handleDefaultChange(ctx: AudioContext): Promise<void> {
    const { devices, activeDeviceId } = this.state
    const lost = this.lostPin
    if (lost) {
      if (devices.some((d) => d.deviceId === lost)) {
        const g = ++this.gen
        this.returning = g
        try {
          await applySinkId(ctx, lost)
        } catch {
          return // continua na padrão
        } finally {
          if (this.returning === g) this.returning = 0
        }
        if (g !== this.gen) return
        this.lostPin = ''
        this.warnedDefault = ''
        this.update({ activeDeviceId: lost, missing: false })
        this.hooks.notice('warning', outputBackNotice(this.nameOf(lost)))
      } else if (activeDeviceId === '' && this.pinnedDefault() !== '') {
        // A primeira enumeração após a queda ainda trazia o apelido velho: agora a nova padrão resolve.
        const next = this.pinnedDefault()
        const g = ++this.gen
        try {
          await applySinkId(ctx, next)
        } catch {
          return
        }
        if (g === this.gen) this.update({ activeDeviceId: next })
      }
      return
    }
    const pinned = activeDeviceId
    if (!pinned) return
    if (!devices.some((d) => d.deviceId === pinned)) {
      // Tudo que decide é marcado antes de qualquer await: um segundo devicechange cai no ramo acima.
      const g = ++this.gen
      const next = this.pinnedDefault()
      this.lostPin = pinned
      this.warnedDefault = ''
      this.update({ activeDeviceId: next, missing: true })
      this.hooks.notice('error', outputGoneNotice(this.nameOf(pinned)))
      try {
        await applySinkId(ctx, next)
      } catch {
        if (g === this.gen) this.update({ activeDeviceId: '' })
      }
      return
    }
    const current = this.pinnedDefault()
    if (current === pinned) {
      this.warnedDefault = ''
    } else if (current !== '' && current !== this.warnedDefault) {
      this.warnedDefault = current
      this.hooks.notice(
        'warning',
        `O Windows trocou a saída padrão para ${this.labelOf(current)}. O GoStage continua em ${this.labelOf(pinned)}; para trocar, use Ajustes de áudio.`,
      )
    }
  }

  private update(patch: Partial<OutputState>): void {
    this.state = { ...this.state, ...patch }
    this.hooks.onChange()
  }
}
