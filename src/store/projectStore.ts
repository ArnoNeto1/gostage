import { create } from 'zustand'
import { PADS_PER_BANK, createCue, createPad } from '../domain/defaults'
import type { AssetMeta, Cue, Pad, PadBank, Project, ProjectSettings, ProjectSummary } from '../domain/types'
import { normalizeCue, normalizePad, normalizeSettings } from '../domain/validation'
import { newId } from '../lib/ids'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
export type SaveStatus = 'saved' | 'pending' | 'error'

/**
 * Dados do evento aberto (persistidos pelo autosave). Estado puro: I/O fica nos serviços,
 * áudio fica no motor. Toda edição passa por `mutate`, que incrementa `revision`.
 */
export interface ProjectState {
  status: LoadStatus
  error: string | null
  projects: ProjectSummary[]
  project: Project | null
  /** Metadados dos áudios do evento aberto, por id. */
  assets: Record<string, AssetMeta>
  /** Incrementa a cada edição do projeto — o autosave observa isto. */
  revision: number
  saveStatus: SaveStatus

  setProjects(list: ProjectSummary[]): void
  beginLoading(): void
  failLoading(message: string): void
  setLoadedProject(project: Project, assets: AssetMeta[]): void
  closeProject(): void
  upsertAsset(meta: AssetMeta): void
  removeAssetMeta(assetId: string): void
  setSaveStatus(status: SaveStatus): void

  renameProject(name: string): void
  addCue(partial?: Partial<Cue>, index?: number): Cue | null
  updateCue(id: string, patch: Partial<Cue>): void
  removeCue(id: string): void
  moveCue(fromIndex: number, toIndex: number): void
  duplicateCue(id: string): Cue | null
  setPad(bank: PadBank, slot: number, patch: Partial<Pad>): Pad | null
  updatePad(id: string, patch: Partial<Pad>): void
  removePad(id: string): void
  updateSettings(patch: Partial<ProjectSettings>): void
}

/** Move um item (semântica do `arrayMove` do dnd-kit). Índices inválidos não mudam nada. */
export function arrayMove<T>(list: readonly T[], from: number, to: number): T[] {
  const copy = list.slice()
  if (from === to || from < 0 || to < 0 || from >= copy.length || to >= copy.length) return copy
  const [item] = copy.splice(from, 1)
  copy.splice(to, 0, item)
  return copy
}

export const useProjectStore = create<ProjectState>()((set, get) => {
  /** Aplica uma edição ao projeto aberto. A receita devolve `null` quando nada muda. */
  const mutate = (recipe: (project: Project) => Project | null): void => {
    set((state) => {
      if (!state.project) return state
      const next = recipe(state.project)
      if (!next || next === state.project) return state
      return { project: { ...next, updatedAt: Date.now() }, revision: state.revision + 1, saveStatus: 'pending' }
    })
  }

  return {
    status: 'idle',
    error: null,
    projects: [],
    project: null,
    assets: {},
    revision: 0,
    saveStatus: 'saved',

    setProjects: (projects) => set({ projects }),
    beginLoading: () => set({ status: 'loading', error: null }),
    failLoading: (message) => set({ status: 'error', error: message }),
    setLoadedProject: (project, assets) =>
      set({
        project,
        assets: Object.fromEntries(assets.map((a) => [a.id, a])),
        status: 'ready',
        error: null,
        saveStatus: 'saved',
      }),
    closeProject: () => set({ project: null, assets: {}, status: 'idle' }),
    upsertAsset: (meta) => set((s) => ({ assets: { ...s.assets, [meta.id]: meta } })),
    removeAssetMeta: (assetId) =>
      set((s) => {
        if (!(assetId in s.assets)) return s
        const assets = { ...s.assets }
        delete assets[assetId]
        return { assets }
      }),
    setSaveStatus: (saveStatus) => set({ saveStatus }),

    renameProject: (name) =>
      mutate((p) => {
        const next = name.slice(0, 200)
        return next === p.name ? null : { ...p, name: next }
      }),

    addCue: (partial = {}, index) => {
      if (!get().project) return null
      const cue = normalizeCue(createCue(partial))
      mutate((p) => {
        const cues = p.cues.slice()
        const at = index === undefined ? cues.length : Math.max(0, Math.min(index, cues.length))
        cues.splice(at, 0, cue)
        return { ...p, cues }
      })
      return cue
    },

    updateCue: (id, patch) =>
      mutate((p) => {
        const index = p.cues.findIndex((c) => c.id === id)
        if (index < 0) return null
        const cues = p.cues.slice()
        cues[index] = normalizeCue({ ...cues[index], ...patch, id })
        return { ...p, cues }
      }),

    removeCue: (id) =>
      mutate((p) => {
        const cues = p.cues.filter((c) => c.id !== id)
        return cues.length === p.cues.length ? null : { ...p, cues }
      }),

    moveCue: (fromIndex, toIndex) =>
      mutate((p) => {
        const cues = arrayMove(p.cues, fromIndex, toIndex)
        return cues.every((c, i) => c === p.cues[i]) ? null : { ...p, cues }
      }),

    duplicateCue: (id) => {
      const project = get().project
      const index = project ? project.cues.findIndex((c) => c.id === id) : -1
      if (!project || index < 0) return null
      const source = project.cues[index]
      const copy = normalizeCue({ ...source, id: newId(), name: `${source.name} (cópia)` })
      mutate((p) => {
        const cues = p.cues.slice()
        cues.splice(index + 1, 0, copy)
        return { ...p, cues }
      })
      return copy
    },

    setPad: (bank, slot, patch) => {
      const project = get().project
      if (!project || !Number.isInteger(slot) || slot < 0 || slot >= PADS_PER_BANK) return null
      const existing = project.pads.find((pd) => pd.bank === bank && pd.slot === slot)
      const pad = normalizePad(
        existing ? { ...existing, ...patch, id: existing.id, bank, slot } : createPad(bank, slot, { ...patch, bank, slot }),
      )
      mutate((p) => {
        const pads = p.pads.filter((pd) => !(pd.bank === bank && pd.slot === slot))
        pads.push(pad)
        return { ...p, pads }
      })
      return pad
    },

    updatePad: (id, patch) =>
      mutate((p) => {
        const index = p.pads.findIndex((pd) => pd.id === id)
        if (index < 0) return null
        const pads = p.pads.slice()
        const current = pads[index]
        pads[index] = normalizePad({ ...current, ...patch, id, bank: current.bank, slot: current.slot })
        return { ...p, pads }
      }),

    removePad: (id) =>
      mutate((p) => {
        const pads = p.pads.filter((pd) => pd.id !== id)
        return pads.length === p.pads.length ? null : { ...p, pads }
      }),

    updateSettings: (patch) => mutate((p) => ({ ...p, settings: normalizeSettings({ ...p.settings, ...patch }) })),
  }
})
