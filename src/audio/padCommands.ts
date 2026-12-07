import type { Pad } from '../domain/types'
import type { PadAction } from './decisions'
import type { AssetRegistry } from './AssetRegistry'
import { decodePadAudio } from './padDecode'
import type { PadPlayer } from './PadPlayer'
import type { EngineNotice } from './types'

export interface PadCommandsDeps {
  registry: AssetRegistry
  ctx: () => AudioContext | null
  pads: () => PadPlayer | null
  resume: () => void
  queueNotify: () => void
  notice: (level: EngineNotice['level'], scope: EngineNotice['scope'], message: string, refId?: string) => void
}

/** Bus B no motor: preparo (decodificação), disparo e comandos dos pads. O AudioEngine repassa para cá. */
export class PadCommands {
  private readonly deps: PadCommandsDeps

  constructor(deps: PadCommandsDeps) {
    this.deps = deps
  }

  /** Marca áudios como de pad e decodifica (agora, ou ao ativar o motor). */
  prepare(assetIds: Iterable<string>): void {
    const ids: string[] = []
    for (const id of assetIds) {
      this.deps.registry.markPadAsset(id)
      ids.push(id)
    }
    if (this.deps.ctx()) void this.decode(ids)
  }

  isReady(assetId: string): boolean {
    return this.deps.registry.getBuffer(assetId) !== undefined
  }

  /**
   * Dispara um pad e devolve o que o motor fez ('start', 'restart' ou 'stop'); `false` = recusado.
   * Nunca dispara "atrasado": se o áudio ainda não está decodificado, recusa e avisa.
   */
  trigger(pad: Pad): PadAction | false {
    const { registry, notice } = this.deps
    const ctx = this.deps.ctx()
    const pads = this.deps.pads()
    if (!ctx || !pads) {
      notice('error', 'context', 'Ative o áudio antes de tocar', pad.id)
      return false
    }
    if (!pad.assetId) return false
    const buffer = registry.getBuffer(pad.assetId)
    if (!buffer) {
      this.prepare([pad.assetId])
      notice('warning', 'pad', `"${pad.name}" ainda está carregando`, pad.id)
      return false
    }
    if (ctx.state !== 'running') this.deps.resume()
    return pads.trigger(pad, buffer)
  }

  release(padId: string): void {
    this.deps.pads()?.releasePad(padId)
    this.deps.queueNotify()
  }

  /** Decodifica os áudios de pad (no-op sem motor ativo). */
  async decode(ids: string[]): Promise<void> {
    const ctx = this.deps.ctx()
    if (!ctx) return
    await decodePadAudio(ctx, this.deps.registry, ids, {
      notice: (level, message, id) => this.deps.notice(level, 'pad', message, id),
      onDecoded: () => this.deps.queueNotify(),
    })
  }
}
