import { create } from 'zustand'
import type { EngineSnapshot } from '../audio/types'

const EMPTY_SNAPSHOT: EngineSnapshot = {
  ready: false,
  contextState: 'inactive',
  sampleRate: 0,
  baseLatency: 0,
  outputLatency: 0,
  channels: [],
  padVoices: {},
  activeCount: 0,
  duckActive: false,
  duckAuto: false,
  duckHeld: false,
  armedCueId: null,
  output: { supported: false, deviceId: '', activeDeviceId: '', devices: [], labelsAvailable: false, missing: false },
  preview: { deviceId: '', volume: 1, missing: false, route: 'main' },
  inputs: { channels: [], devices: [], labelsAvailable: false },
  lastNotice: null,
}

/**
 * Espelho discreto do motor (muda só em eventos de ciclo de vida, nunca por frame).
 * Progresso, countdown e medidores são lidos direto do motor via requestAnimationFrame.
 */
interface PlaybackState {
  engine: EngineSnapshot
  /** cueId → instante do último disparo (status "Já Tocada"). */
  played: Record<string, number>
  applySnapshot(snapshot: EngineSnapshot, startedCueIds: readonly string[]): void
  /** Marca linhas como "Feito" agora (os passos, que não passam pelo motor como disparo). */
  markPlayed(ids: readonly string[]): void
  resetPlayed(): void
  /** Esquece as marcas de cues que não existem mais (excluídas ou de outro evento). */
  retainPlayed(cueIds: ReadonlySet<string>): void
}

export const usePlaybackStore = create<PlaybackState>()((set) => ({
  engine: EMPTY_SNAPSHOT,
  played: {},

  applySnapshot: (engine, startedCueIds) =>
    set((s) => {
      if (startedCueIds.length === 0) return { engine }
      const played = { ...s.played }
      const now = Date.now()
      for (const cueId of startedCueIds) played[cueId] = now
      return { engine, played }
    }),
  markPlayed: (ids) =>
    set((s) => {
      if (ids.length === 0) return s
      const played = { ...s.played }
      const now = Date.now()
      for (const id of ids) played[id] = now
      return { played }
    }),
  resetPlayed: () => set({ played: {} }),
  retainPlayed: (cueIds) =>
    set((s) => {
      const ids = Object.keys(s.played)
      if (ids.every((id) => cueIds.has(id))) return s
      return { played: Object.fromEntries(ids.filter((id) => cueIds.has(id)).map((id) => [id, s.played[id]])) }
    }),
}))
