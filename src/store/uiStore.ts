import { create } from 'zustand'
import { DEFAULT_LIST_ID } from '../domain/lists'
import type { PadBank } from '../domain/types'
import type { StorageStatus } from '../persistence/storage'

export type ToastLevel = 'error' | 'warning' | 'info'
/**
 * Janelas de apoio: gestão de eventos/backup, guia de atalhos, trocar as teclas, roteiro para imprimir e
 * checagem antes do evento.
 */
export type DialogId = 'events' | 'shortcuts' | 'keys' | 'print' | 'checklist' | 'input' | 'sequence' | 'ecad' | 'remote' | 'projector'

/** O que a janela do canal de entrada faz: criar, renomear/remover ou trocar o aparelho. */
export type InputDialogTarget = { kind: 'add' } | { kind: 'edit'; channelId: string } | { kind: 'swap'; channelId: string }

/** Para onde vai o som escolhido na biblioteca de efeitos: um slot da mesa ou o fim do roteiro. */
/** Onde o som da biblioteca entra: um lugar da mesa ou o fim de uma lista (a aba aberta no clique). */
export type LibraryTarget = { kind: 'pad'; bank: PadBank; slot: number } | { kind: 'cue'; listId: string }

export interface Toast {
  id: number
  level: ToastLevel
  message: string
  /** Fica até o operador dispensar, como os erros (ex.: a ordem do roteiro mudou e precisa ser conferida). */
  sticky?: boolean
}

const MAX_TOASTS = 4
let toastSequence = 0

/** Estado de interface (sem áudio e fora do arquivo do evento). */
interface UiState {
  /** Alvo do próximo GO na aba aberta; `null` = fim da lista. Espelha `listSelection[activeListId]`. */
  selectedCueId: string | null
  /** A lista da aba aberta (do momento: não vai para o arquivo). */
  activeListId: string
  /**
   * A próxima de cada lista (`null` = fim da lista). Para a aba aberta, quem vale é `selectedCueId`
   * (ver `selectedIn`).
   */
  listSelection: Readonly<Record<string, string | null>>
  editingCueId: string | null
  editingPadId: string | null
  dialog: DialogId | null
  padBank: PadBank
  storage: StorageStatus | null
  toasts: Toast[]
  /** Passador de slides (preferência desta máquina): PageDown = TOCAR, PageUp = faixa anterior. */
  presenterRemote: boolean
  /** Ajustes de áudio (popover do cabeçalho) abertos: a checagem antes do evento também os abre. */
  settingsOpen: boolean
  /**
   * Biblioteca de efeitos aberta, com o destino do som; `null` = fechada. Abre por cima do editor do
   * efeito (que continua aberto embaixo).
   */
  library: LibraryTarget | null
  /** Alvo da janela do canal de entrada (`dialog === 'input'`); `null` = fechada. */
  inputDialog: InputDialogTarget | null
  /** Faixas marcadas para "Tocar juntas". Só na tela: não vão para o evento nem para a cópia. */
  markedCueIds: readonly string[]

  /** Abre uma janela de apoio (os editores e a biblioteca fecham). */
  openDialog(dialog: DialogId): void
  closeDialog(): void
  /** A próxima de uma lista (da aba aberta, sem `listId`). */
  selectCue(id: string | null, listId?: string): void
  /** Abre a aba da lista. As marcas do "Tocar juntas" são da aba: limpam. */
  setActiveList(id: string): void
  /** Evento novo: abre a aba `activeListId` e esquece a próxima de todas as listas. */
  resetLists(activeListId: string): void
  /** A lista saiu do evento: esquece a próxima dela. */
  forgetList(id: string): void
  openEditor(cueId: string): void
  closeEditor(): void
  openPadEditor(padId: string): void
  closePadEditor(): void
  setPadBank(bank: PadBank): void
  setStorage(status: StorageStatus): void
  setPresenterRemote(on: boolean): void
  setSettingsOpen(open: boolean): void
  /** Abre a janela do canal de entrada (os editores e a biblioteca fecham). */
  openInputDialog(target: InputDialogTarget): void
  openLibrary(target: LibraryTarget): void
  closeLibrary(): void
  /** Marca ou desmarca a faixa para "Tocar juntas". */
  toggleMarked(cueId: string): void
  clearMarked(): void
  /** `sticky`: o aviso não some sozinho (os erros nunca somem sozinhos). */
  pushToast(level: ToastLevel, message: string, sticky?: boolean): void
  dismissToast(id: number): void
}

export const useUiStore = create<UiState>()((set, get) => ({
  selectedCueId: null,
  activeListId: DEFAULT_LIST_ID,
  listSelection: {},
  editingCueId: null,
  editingPadId: null,
  dialog: null,
  padBank: 'A',
  storage: null,
  toasts: [],
  presenterRemote: false,
  settingsOpen: false,
  library: null,
  inputDialog: null,
  markedCueIds: [],

  openDialog: (dialog) => set({ dialog, inputDialog: null, editingCueId: null, editingPadId: null, library: null }),
  openInputDialog: (inputDialog) => set({ dialog: 'input', inputDialog, editingCueId: null, editingPadId: null, library: null }),
  closeDialog: () => set({ dialog: null, inputDialog: null }),
  selectCue: (id, listId) => {
    const s = get()
    const target = listId ?? s.activeListId
    if (target === s.activeListId) {
      if (s.selectedCueId !== id || s.listSelection[target] !== id) {
        set({ selectedCueId: id, listSelection: { ...s.listSelection, [target]: id } })
      }
    } else if (s.listSelection[target] !== id) {
      set({ listSelection: { ...s.listSelection, [target]: id } })
    }
  },
  setActiveList: (id) => {
    const s = get()
    if (s.activeListId === id) return
    set({
      // A próxima da aba que fecha fica guardada (`selectedCueId` é quem vale para ela).
      listSelection: { ...s.listSelection, [s.activeListId]: s.selectedCueId },
      activeListId: id,
      selectedCueId: s.listSelection[id] ?? null,
      markedCueIds: s.markedCueIds.length > 0 ? [] : s.markedCueIds,
    })
  },
  resetLists: (activeListId) => set({ activeListId, listSelection: {}, selectedCueId: null }),
  forgetList: (id) => {
    const s = get()
    if (!(id in s.listSelection)) return
    const listSelection = { ...s.listSelection }
    delete listSelection[id]
    set({ listSelection })
  },
  openEditor: (cueId) => set({ editingCueId: cueId, editingPadId: null, library: null }),
  closeEditor: () => set({ editingCueId: null }),
  openPadEditor: (padId) => set({ editingPadId: padId, editingCueId: null, library: null }),
  closePadEditor: () => set({ editingPadId: null }),
  setPadBank: (padBank) => set({ padBank }),
  setStorage: (storage) => set({ storage }),
  setPresenterRemote: (presenterRemote) => set({ presenterRemote }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  openLibrary: (library) => set({ library }),
  closeLibrary: () => set({ library: null }),
  toggleMarked: (cueId) =>
    set((s) => ({
      markedCueIds: s.markedCueIds.includes(cueId) ? s.markedCueIds.filter((id) => id !== cueId) : [...s.markedCueIds, cueId],
    })),
  clearMarked: () => {
    if (get().markedCueIds.length > 0) set({ markedCueIds: [] })
  },
  pushToast: (level, message, sticky = false) =>
    set((s) => {
      // O mesmo aviso repetido não empilha.
      if (s.toasts.some((t) => t.message === message)) return s
      const toast: Toast = sticky ? { id: ++toastSequence, level, message, sticky } : { id: ++toastSequence, level, message }
      return { toasts: [toast, ...s.toasts].slice(0, MAX_TOASTS) }
    }),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))

/** A próxima de uma lista: a da aba aberta é `selectedCueId`; a das outras, a guardada (`null` = fim). */
export function selectedIn(state: Pick<UiState, 'selectedCueId' | 'activeListId' | 'listSelection'>, listId: string): string | null {
  return listId === state.activeListId ? state.selectedCueId : (state.listSelection[listId] ?? null)
}
