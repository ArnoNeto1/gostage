import { create } from 'zustand'

/** A Esperar armada, como a tela mostra: quem escreve é o executor dos passos; a tela só lê. */
export interface PendingWaitView {
  /** A lista da espera (ela segue contando com outra aba aberta). */
  listId: string
  /** A Esperar (ou as seguidas). */
  waitIds: readonly string[]
  /** A linha que toca sozinha. */
  targetId: string
  /** 'end' = esperando a de cima acabar; 'count' = contando. */
  phase: 'end' | 'count'
  /** ms (performance.now) do disparo; `null` na fase 'end'. */
  fireAt: number | null
  /** Soma das Esperar da cadeia. */
  seconds: number
  /** Nome da linha de cima (de um passo, o nome do passo). */
  aboveName: string
}

interface StepState {
  pending: PendingWaitView | null
  setPending(view: PendingWaitView | null): void
}

export const useStepStore = create<StepState>()((set) => ({
  pending: null,
  setPending: (pending) => set({ pending }),
}))
