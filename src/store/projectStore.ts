import { create } from 'zustand'
import { DEFAULT_ECAD, PADS_PER_BANK, createCue, createPad } from '../domain/defaults'
import type { AssetMeta, Cue, EcadSettings, Pad, PadBank, Project, ProjectSettings, ProjectSummary } from '../domain/types'
import { normalizeCue, normalizePad, normalizeSettings, sanitizeEcad } from '../domain/validation'
import { newId } from '../lib/ids'
import { APPLY_FOLLOW_EDIT, changedFields, cueEdit, itemNoun, padEdit, padRef, quoted, settingsEdit } from './editLabels'
import {
  EMPTY_HISTORY,
  applyContent,
  contentOf,
  recordEdit,
  redoStep,
  undoStep,
  type EditHistory,
  type EditInfo,
  type EditableContent,
  type HistoryMove,
} from './history'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
export type SaveStatus = 'saved' | 'pending' | 'error'

/**
 * Dados do evento aberto (persistidos pelo autosave). Estado puro: I/O fica nos serviços,
 * áudio fica no motor. Toda edição passa por `mutate`, que incrementa `revision` e registra o
 * passo de Desfazer/Refazer.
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
  /** Desfazer/Refazer do evento aberto (até 50 passos; zera ao abrir ou fechar um evento). */
  history: EditHistory

  setProjects(list: ProjectSummary[]): void
  beginLoading(): void
  failLoading(message: string): void
  setLoadedProject(project: Project, assets: AssetMeta[]): void
  closeProject(): void
  upsertAsset(meta: AssetMeta): void
  removeAssetMeta(assetId: string): void
  setSaveStatus(status: SaveStatus): void

  renameProject(name: string): void
  /** Cabeçalho do relatório do ECAD. Fora do Desfazer: é preencher um formulário, não editar o roteiro. */
  updateEcad(patch: Partial<EcadSettings>): void
  addCue(partial?: Partial<Cue>, index?: number): Cue | null
  updateCue(id: string, patch: Partial<Cue>): void
  removeCue(id: string): void
  moveCue(fromIndex: number, toIndex: number): void
  duplicateCue(id: string): Cue | null
  setPad(bank: PadBank, slot: number, patch: Partial<Pad>): Pad | null
  updatePad(id: string, patch: Partial<Pad>): void
  removePad(id: string): void
  updateSettings(patch: Partial<ProjectSettings>): void
  /**
   * Liga a emenda em todas as faixas, com os segundos e a troca inteligente do roteiro. Um passo de
   * Desfazer. Devolve quantas faixas mudaram (0 = nada a fazer, sem passo).
   */
  applyFollowToAll(): number

  /** Desfaz a última edição. Devolve o nome dela, ou `null` se não havia o que desfazer. */
  undo(): string | null
  /** Refaz a última edição desfeita. Devolve o nome dela, ou `null` se não havia o que refazer. */
  redo(): string | null
  /** Esquece o histórico (evento recém-montado, como a demonstração). */
  clearHistory(): void
}

type Trimmed = Pick<Cue, 'assetId' | 'trimIn' | 'trimOut'>

/**
 * Trocar o áudio de uma faixa ou de um efeito: o Começo/Fim eram do arquivo anterior e não valem
 * para o novo. Se o pedido não traz o corte, ele volta ao arquivo inteiro (Começo 0, Fim no fim);
 * Desfazer devolve áudio e corte juntos. Item sem áudio (ficou sem o arquivo ao importar uma cópia)
 * guarda o corte: escolher o arquivo de novo o recupera.
 */
function trimResetForNewAudio(current: Trimmed, patch: Partial<Trimmed>): Partial<Trimmed> {
  if (patch.assetId === undefined || patch.assetId === current.assetId || current.assetId === null) return {}
  return { trimIn: 0, trimOut: null }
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
  /**
   * Aplica uma edição ao projeto aberto. A receita devolve `null` quando nada muda; `edit` é o
   * passo para Desfazer/Refazer (`null` = não registra, como o volume Geral).
   */
  const mutate = (recipe: (project: Project) => Project | null, edit: EditInfo | null): void => {
    set((state) => {
      if (!state.project) return state
      const next = recipe(state.project)
      if (!next || next === state.project) return state
      const now = Date.now()
      return {
        project: { ...next, updatedAt: now },
        revision: state.revision + 1,
        saveStatus: 'pending',
        history: edit ? recordEdit(state.history, contentOf(state.project), edit, now) : state.history,
      }
    })
  }

  /** Desfazer ou refazer: põe no evento o conteúdo do passo e devolve o nome dele. */
  const travel = (move: (history: EditHistory, current: EditableContent) => HistoryMove | null): string | null => {
    const { project, history } = get()
    if (!project) return null
    const result = move(history, contentOf(project))
    if (!result) return null
    set((state) => ({
      project: { ...applyContent(project, result.restore), updatedAt: Date.now() },
      history: result.history,
      revision: state.revision + 1,
      saveStatus: 'pending',
    }))
    return result.label
  }

  return {
    status: 'idle',
    error: null,
    projects: [],
    project: null,
    assets: {},
    revision: 0,
    saveStatus: 'saved',
    history: EMPTY_HISTORY,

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
        history: EMPTY_HISTORY,
      }),
    closeProject: () => set({ project: null, assets: {}, status: 'idle', history: EMPTY_HISTORY }),
    upsertAsset: (meta) => set((s) => ({ assets: { ...s.assets, [meta.id]: meta } })),
    removeAssetMeta: (assetId) =>
      set((s) => {
        if (!(assetId in s.assets)) return s
        const assets = { ...s.assets }
        delete assets[assetId]
        return { assets }
      }),
    setSaveStatus: (saveStatus) => set({ saveStatus }),

    renameProject: (name) => {
      const next = name.slice(0, 200)
      mutate((p) => (next === p.name ? null : { ...p, name: next }), { label: 'Renomear o evento', key: 'evento:name' })
    },

    updateEcad: (patch) => {
      mutate((p) => {
        const current = p.ecad ?? DEFAULT_ECAD
        const next = sanitizeEcad({ ...current, ...patch })
        return (Object.keys(next) as (keyof EcadSettings)[]).every((k) => next[k] === current[k]) ? null : { ...p, ecad: next }
      }, null)
    },

    addCue: (partial = {}, index) => {
      if (!get().project) return null
      const duration = partial.assetId ? get().assets[partial.assetId]?.duration : undefined
      const cue = normalizeCue(createCue(partial), { duration })
      mutate(
        (p) => {
          const cues = p.cues.slice()
          const at = index === undefined ? cues.length : Math.max(0, Math.min(index, cues.length))
          cues.splice(at, 0, cue)
          return { ...p, cues }
        },
        { label: `Adicionar ${itemNoun(cue)} ${quoted(cue.name)}` },
      )
      return cue
    },

    updateCue: (id, patch) => {
      const current = get().project?.cues.find((c) => c.id === id)
      if (!current) return
      const reset = trimResetForNewAudio(current, patch)
      // Áudio novo: o trecho que repete era do arquivo anterior: desliga, e os marcadores zeram (religar não os
      // traz de volta com outro arquivo). Aqui, e não em `trimResetForNewAudio`, que também serve aos efeitos.
      const vampOff = Object.keys(reset).length > 0 ? { vamp: false, vampStart: 0, vampEnd: 0 } : {}
      const assetId = patch.assetId === undefined ? current.assetId : patch.assetId
      const duration = assetId ? get().assets[assetId]?.duration : undefined
      const next = normalizeCue({ ...current, ...reset, ...vampOff, ...patch, id }, { duration, patch })
      const changed = changedFields(current, next)
      // Nada mudou de fato (ex.: clicar na etiqueta que já está marcada): nem revisão, nem passo.
      if (changed.length === 0) return
      mutate((p) => {
        const index = p.cues.findIndex((c) => c.id === id)
        if (index < 0) return null
        const cues = p.cues.slice()
        cues[index] = next
        return { ...p, cues }
      }, cueEdit(current, changed, next))
    },

    removeCue: (id) => {
      const cue = get().project?.cues.find((c) => c.id === id)
      if (!cue) return
      mutate(
        (p) => {
          const cues = p.cues.filter((c) => c.id !== id)
          return cues.length === p.cues.length ? null : { ...p, cues }
        },
        { label: `Excluir ${itemNoun(cue)} ${quoted(cue.name)}` },
      )
    },

    moveCue: (fromIndex, toIndex) => {
      const cue = get().project?.cues[fromIndex]
      mutate(
        (p) => {
          const cues = arrayMove(p.cues, fromIndex, toIndex)
          return cues.every((c, i) => c === p.cues[i]) ? null : { ...p, cues }
        },
        { label: `Mover ${cue ? itemNoun(cue) : 'faixa'} ${quoted(cue?.name ?? '')}` },
      )
    },

    duplicateCue: (id) => {
      const project = get().project
      const index = project ? project.cues.findIndex((c) => c.id === id) : -1
      if (!project || index < 0) return null
      const source = project.cues[index]
      const copy = normalizeCue({ ...source, id: newId(), name: source.step ? source.name : `${source.name} (cópia)` })
      mutate(
        (p) => {
          const cues = p.cues.slice()
          cues.splice(index + 1, 0, copy)
          return { ...p, cues }
        },
        { label: `Duplicar ${itemNoun(source)} ${quoted(source.name)}` },
      )
      return copy
    },

    setPad: (bank, slot, patch) => {
      const project = get().project
      if (!project || !Number.isInteger(slot) || slot < 0 || slot >= PADS_PER_BANK) return null
      const existing = project.pads.find((pd) => pd.bank === bank && pd.slot === slot)
      const pad = normalizePad(
        existing
          ? { ...existing, ...trimResetForNewAudio(existing, patch), ...patch, id: existing.id, bank, slot }
          : createPad(bank, slot, { ...patch, bank, slot }),
      )
      const changed = existing ? changedFields(existing, pad) : []
      if (existing && changed.length === 0) return existing
      mutate(
        (p) => {
          const pads = p.pads.filter((pd) => !(pd.bank === bank && pd.slot === slot))
          pads.push(pad)
          return { ...p, pads }
        },
        existing ? padEdit(existing, changed) : { label: `Criar efeito ${padRef(pad)}` },
      )
      return pad
    },

    updatePad: (id, patch) => {
      const current = get().project?.pads.find((pd) => pd.id === id)
      if (!current) return
      const next = normalizePad({
        ...current,
        ...trimResetForNewAudio(current, patch),
        ...patch,
        id,
        bank: current.bank,
        slot: current.slot,
      })
      const changed = changedFields(current, next)
      if (changed.length === 0) return
      mutate((p) => {
        const index = p.pads.findIndex((pd) => pd.id === id)
        if (index < 0) return null
        const pads = p.pads.slice()
        pads[index] = next
        return { ...p, pads }
      }, padEdit(current, changed))
    },

    removePad: (id) => {
      const pad = get().project?.pads.find((pd) => pd.id === id)
      if (!pad) return
      mutate(
        (p) => {
          const pads = p.pads.filter((pd) => pd.id !== id)
          return pads.length === p.pads.length ? null : { ...p, pads }
        },
        { label: `Esvaziar efeito ${padRef(pad)}` },
      )
    },

    updateSettings: (patch) => {
      const current = get().project?.settings
      if (!current) return
      const next = normalizeSettings({ ...current, ...patch })
      const changed = changedFields(current, next)
      if (changed.length === 0) return
      mutate((p) => ({ ...p, settings: next }), settingsEdit(changed, current, next))
    },

    applyFollowToAll: () => {
      const project = get().project
      if (!project) return 0
      const { sequenceFollowSeconds: autoFollowSeconds, sequenceSmartFollow: smartFollow } = project.settings
      const target = { autoFollow: true, autoFollowSeconds, smartFollow }
      // Faixa com Repetir e passo ficam fora da sequência: não são mudados nem contados.
      const cues = project.cues.map((c) => (c.loop || c.step ? c : normalizeCue({ ...c, ...target })))
      const changedCount = cues.filter((c, i) => changedFields(project.cues[i], c).length > 0).length
      if (changedCount === 0) return 0
      mutate((p) => ({ ...p, cues }), APPLY_FOLLOW_EDIT)
      return changedCount
    },

    undo: () => travel(undoStep),
    redo: () => travel(redoStep),
    clearHistory: () => set({ history: EMPTY_HISTORY }),
  }
})
