import { create } from 'zustand'
import type { PadBank } from '../domain/types'
import type { StorageStatus } from '../persistence/storage'

export type OperationMode = 'edit' | 'live'
export type ToastLevel = 'error' | 'warning' | 'info'
/**
 * Janelas de apoio: gestão de eventos/backup, guia de atalhos, trocar as teclas, roteiro para imprimir e
 * checagem antes do evento.
 */
export type DialogId = 'events' | 'shortcuts' | 'keys' | 'print' | 'checklist' | 'input' | 'sequence' | 'ecad'

/** Só abrem no modo edição (e fecham ao entrar no ao vivo). O guia de atalhos abre ao vivo; trocar as teclas, não. */
const EDIT_ONLY_DIALOGS: ReadonlySet<DialogId> = new Set(['events', 'keys', 'checklist', 'sequence', 'ecad'])

/** O que a janela do canal de entrada faz: criar, renomear/remover ou trocar o aparelho. */
export type InputDialogTarget = { kind: 'add' } | { kind: 'edit'; channelId: string } | { kind: 'swap'; channelId: string }

/** Para onde vai o som escolhido na biblioteca de efeitos: um slot da mesa ou o fim do roteiro. */
export type LibraryTarget = { kind: 'pad'; bank: PadBank; slot: number } | { kind: 'cue' }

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
  /** 'live' trava exclusão, reordenação e edição durante o evento. */
  mode: OperationMode
  /** Alvo do próximo GO; `null` = fim do roteiro. */
  selectedCueId: string | null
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
   * Biblioteca de efeitos aberta, com o destino do som; `null` = fechada. Só no modo edição. Abre
   * por cima do editor do efeito (que continua aberto embaixo).
   */
  library: LibraryTarget | null
  /** Alvo da janela do canal de entrada (`dialog === 'input'`); `null` = fechada. */
  inputDialog: InputDialogTarget | null
  /** Faixas marcadas para "Tocar juntas". Só na tela: não vão para o evento nem para a cópia. */
  markedCueIds: readonly string[]

  setMode(mode: OperationMode): void
  /** A gestão de eventos e a checagem antes do evento só abrem no modo edição. */
  openDialog(dialog: DialogId): void
  closeDialog(): void
  selectCue(id: string | null): void
  openEditor(cueId: string): void
  closeEditor(): void
  openPadEditor(padId: string): void
  closePadEditor(): void
  setPadBank(bank: PadBank): void
  setStorage(status: StorageStatus): void
  setPresenterRemote(on: boolean): void
  setSettingsOpen(open: boolean): void
  /** Adicionar e editar só no modo edição; trocar o aparelho também abre ao vivo (canal caído). */
  openInputDialog(target: InputDialogTarget): void
  openLibrary(target: LibraryTarget): void
  closeLibrary(): void
  /** Marca ou desmarca a faixa para "Tocar juntas" (vale no modo edição e no ao vivo). */
  toggleMarked(cueId: string): void
  clearMarked(): void
  /** `sticky`: o aviso não some sozinho (os erros nunca somem sozinhos). */
  pushToast(level: ToastLevel, message: string, sticky?: boolean): void
  dismissToast(id: number): void
}

export const useUiStore = create<UiState>()((set, get) => ({
  mode: 'edit',
  selectedCueId: null,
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

  // Entrar no ao vivo fecha os editores, a biblioteca, a gestão de eventos e a checagem: nada de
  // edição com o evento rolando.
  setMode: (mode) =>
    set((s) => {
      if (mode !== 'live') return { mode }
      // A janela do canal fica no ao vivo só para trocar o aparelho de um canal caído.
      const inputEditOpen = s.dialog === 'input' && s.inputDialog?.kind !== 'swap'
      const closeDialog = (s.dialog !== null && EDIT_ONLY_DIALOGS.has(s.dialog)) || inputEditOpen
      return {
        mode,
        editingCueId: null,
        editingPadId: null,
        library: null,
        dialog: closeDialog ? null : s.dialog,
        inputDialog: closeDialog ? null : s.inputDialog,
      }
    }),
  openDialog: (dialog) => {
    if (EDIT_ONLY_DIALOGS.has(dialog) && get().mode !== 'edit') return
    set({ dialog, inputDialog: null, editingCueId: null, editingPadId: null, library: null })
  },
  openInputDialog: (inputDialog) => {
    if (inputDialog.kind !== 'swap' && get().mode !== 'edit') return
    set({ dialog: 'input', inputDialog, editingCueId: null, editingPadId: null, library: null })
  },
  closeDialog: () => set({ dialog: null, inputDialog: null }),
  selectCue: (selectedCueId) => {
    if (get().selectedCueId !== selectedCueId) set({ selectedCueId })
  },
  openEditor: (cueId) => {
    if (get().mode === 'edit') set({ editingCueId: cueId, editingPadId: null, library: null })
  },
  closeEditor: () => set({ editingCueId: null }),
  openPadEditor: (padId) => {
    if (get().mode === 'edit') set({ editingPadId: padId, editingCueId: null, library: null })
  },
  closePadEditor: () => set({ editingPadId: null }),
  setPadBank: (padBank) => set({ padBank }),
  setStorage: (storage) => set({ storage }),
  setPresenterRemote: (presenterRemote) => set({ presenterRemote }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  openLibrary: (library) => {
    if (get().mode === 'edit') set({ library })
  },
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
