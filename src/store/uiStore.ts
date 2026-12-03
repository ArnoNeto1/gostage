import { create } from 'zustand'
import type { PadBank } from '../domain/types'
import type { StorageStatus } from '../persistence/storage'

export type OperationMode = 'edit' | 'live'
export type ToastLevel = 'error' | 'warning' | 'info'
/** Janelas de apoio: gestão de eventos/backup, guia de atalhos e roteiro para imprimir. */
export type DialogId = 'events' | 'shortcuts' | 'print'

export interface Toast {
  id: number
  level: ToastLevel
  message: string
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

  setMode(mode: OperationMode): void
  /** A gestão de eventos só abre no modo edição. */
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
  pushToast(level: ToastLevel, message: string): void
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

  // Entrar no ao vivo fecha os editores e a gestão de eventos: nada de edição com o evento rolando.
  setMode: (mode) =>
    set((s) =>
      mode === 'live'
        ? { mode, editingCueId: null, editingPadId: null, dialog: s.dialog === 'events' ? null : s.dialog }
        : { mode },
    ),
  openDialog: (dialog) => {
    if (dialog === 'events' && get().mode !== 'edit') return
    set({ dialog, editingCueId: null, editingPadId: null })
  },
  closeDialog: () => set({ dialog: null }),
  selectCue: (selectedCueId) => {
    if (get().selectedCueId !== selectedCueId) set({ selectedCueId })
  },
  openEditor: (cueId) => {
    if (get().mode === 'edit') set({ editingCueId: cueId, editingPadId: null })
  },
  closeEditor: () => set({ editingCueId: null }),
  openPadEditor: (padId) => {
    if (get().mode === 'edit') set({ editingPadId: padId, editingCueId: null })
  },
  closePadEditor: () => set({ editingPadId: null }),
  setPadBank: (padBank) => set({ padBank }),
  setStorage: (storage) => set({ storage }),
  setPresenterRemote: (presenterRemote) => set({ presenterRemote }),
  pushToast: (level, message) =>
    set((s) => {
      // O mesmo aviso repetido não empilha.
      if (s.toasts.some((t) => t.message === message)) return s
      return { toasts: [{ id: ++toastSequence, level, message }, ...s.toasts].slice(0, MAX_TOASTS) }
    }),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))
