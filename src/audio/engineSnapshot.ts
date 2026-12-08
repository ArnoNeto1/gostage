import type { CuePlayer } from './CuePlayer'
import type { InputMixer } from './InputMixer'
import type { OutputRouter } from './outputDevices'
import type { PadPlayer } from './PadPlayer'
import type { PreviewOutput } from './PreviewOutput'
import type { EngineContextState, EngineNotice, EngineSnapshot } from './types'

/** As partes do motor que o snapshot lê (fora do AudioEngine para ele caber no limite de linhas). */
export interface SnapshotParts {
  ctx: AudioContext | null
  cues: CuePlayer | null
  pads: PadPlayer | null
  preview: PreviewOutput
  outputs: OutputRouter
  inputs: InputMixer
  duckActive: boolean
  duckAuto: boolean
  duckHeld: boolean
  activeCount: number
  lastNotice: EngineNotice | null
}

const NOTICE_RANK: Record<EngineNotice['level'], number> = { info: 0, warning: 1, error: 2 }

/**
 * O motor guarda um aviso por turno (a tela recebe o último). Um aviso menos grave que chega no mesmo
 * turno não apaga um mais grave que a tela ainda não recebeu: "Entrada disponível" não esconde
 * "ENTRADA DESCONECTADA". Com a mesma gravidade, vale o mais novo.
 */
export function keepsPendingNotice(
  pending: EngineNotice | null,
  shown: EngineNotice | null,
  level: EngineNotice['level'],
): boolean {
  return pending !== null && pending !== shown && NOTICE_RANK[pending.level] > NOTICE_RANK[level]
}

/** Foto do motor para a interface: muda só em eventos de ciclo de vida, nunca por frame. */
export function buildEngineSnapshot(parts: SnapshotParts): EngineSnapshot {
  const { ctx, cues, pads, preview } = parts
  return {
    ready: ctx !== null && ctx.state !== 'closed',
    contextState: ctx ? (ctx.state as EngineContextState) : 'inactive',
    sampleRate: ctx?.sampleRate ?? 0,
    baseLatency: ctx?.baseLatency ?? 0,
    outputLatency: ctx?.outputLatency ?? 0,
    // A prévia no fone entra junto: o editor usa a lista para "Parar prévia" e "Marcar aqui".
    channels: [...(cues?.infos() ?? []), ...preview.infos()],
    padVoices: pads?.voiceCounts() ?? {},
    activeCount: parts.activeCount,
    duckActive: parts.duckActive,
    duckAuto: parts.duckAuto,
    duckHeld: parts.duckHeld,
    armedCueId: cues?.armedCueId ?? null,
    output: parts.outputs.snapshot,
    preview: preview.snapshot,
    inputs: parts.inputs.snapshot,
    lastNotice: parts.lastNotice,
  }
}
