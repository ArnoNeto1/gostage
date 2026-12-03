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

/**
 * Pede permissão de microfone SÓ para o navegador revelar os nomes das saídas.
 * Nada é gravado: as trilhas são encerradas na hora.
 */
export async function requestDeviceLabels(): Promise<boolean> {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!media?.getUserMedia) return false
  try {
    const stream = await media.getUserMedia({ audio: true })
    for (const track of stream.getTracks()) track.stop()
    return true
  } catch {
    return false
  }
}

/** Direciona o AudioContext para uma saída ('' = padrão do sistema). */
export async function applySinkId(ctx: AudioContext, deviceId: string): Promise<void> {
  const target = ctx as SinkCapableContext
  if (typeof target.setSinkId !== 'function') {
    throw new Error('Este navegador não permite escolher a saída de áudio')
  }
  await target.setSinkId(deviceId)
}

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

  /** Define a saída ('' = padrão). Aplicada já, se o motor estiver ativo; senão, na ativação. */
  async select(deviceId: string): Promise<boolean> {
    this.warnedDefault = ''
    this.update({ deviceId, missing: false })
    return this.hooks.getContext() ? this.apply(deviceId) : true
  }

  async refresh(): Promise<void> {
    try {
      const { devices, labelsAvailable } = await listOutputDevices()
      this.update({ devices, labelsAvailable })
    } catch {
      // enumerateDevices indisponível
    }
  }

  async revealNames(): Promise<boolean> {
    const granted = await requestDeviceLabels()
    await this.refresh()
    return granted
  }

  /** Falha do dispositivo (evento `error` do AudioContext): tenta a saída padrão. */
  fallbackToDefault(): void {
    const ctx = this.hooks.getContext()
    if (ctx && this.state.supported && this.state.deviceId) void applySinkId(ctx, '').catch(() => undefined)
  }

  private async apply(deviceId: string): Promise<boolean> {
    const ctx = this.hooks.getContext()
    if (!ctx) return false
    if (!this.state.supported) {
      if (deviceId) this.hooks.notice('warning', 'Este navegador não permite escolher a saída; usando a padrão do sistema')
      return false
    }
    // Padrão do sistema: troca o apelido pelo aparelho real (sem nomes, segue o '' de sempre).
    let target = deviceId
    if (deviceId === '') {
      await this.refresh()
      target = this.pinnedDefault()
    }
    try {
      await applySinkId(ctx, target)
      this.update({ activeDeviceId: target })
      return true
    } catch (err) {
      this.hooks.notice('error', `Saída de áudio indisponível (${errorMessage(err)}). Usando a padrão do sistema.`)
      try {
        await applySinkId(ctx, '')
      } catch {
        // segue na saída atual
      }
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
      this.hooks.notice('error', 'SAÍDA DE ÁUDIO DESCONECTADA — tocando na saída padrão do sistema')
      try {
        await applySinkId(ctx, '')
      } catch {
        // segue na saída atual
      }
    } else if (present && missing) {
      try {
        await applySinkId(ctx, deviceId)
        this.update({ missing: false })
        this.hooks.notice('warning', 'Saída de áudio reconectada')
      } catch {
        // continua na padrão
      }
    }
  }

  /** Escolha "Padrão do sistema" fixada num aparelho: troca da padrão só avisa; aparelho que sumiu cai na nova padrão. */
  private async handleDefaultChange(ctx: AudioContext): Promise<void> {
    const pinned = this.state.activeDeviceId
    if (!pinned) return
    if (!this.state.devices.some((d) => d.deviceId === pinned)) {
      this.warnedDefault = ''
      this.hooks.notice('error', 'SAÍDA DE ÁUDIO DESCONECTADA — tocando na saída padrão do sistema')
      const next = this.pinnedDefault()
      try {
        await applySinkId(ctx, next)
        this.update({ activeDeviceId: next })
      } catch {
        // segue na saída atual
      }
      return
    }
    const current = this.pinnedDefault()
    if (current === '' || current === pinned) {
      this.warnedDefault = ''
    } else if (current !== this.warnedDefault) {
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
