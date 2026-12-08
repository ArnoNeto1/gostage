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
  /** As esperas pendentes, uma por lista (lista sem espera não aparece). */
  waits: Readonly<Record<string, PendingWaitView>>
  setPending(listId: string, view: PendingWaitView | null): void
}

export const useStepStore = create<StepState>()((set) => ({
  waits: {},
  setPending: (listId, view) =>
    set((s) => {
      const waits = { ...s.waits }
      if (view) waits[listId] = view
      else if (listId in waits) delete waits[listId]
      else return s
      return { waits }
    }),
}))

/** A espera que tem a Esperar `cueId` na cadeia, em qualquer lista. */
export function waitWith(waits: StepState['waits'], cueId: string): PendingWaitView | null {
  return Object.values(waits).find((view) => view.waitIds.includes(cueId)) ?? null
}

/** A espera cujo alvo (a linha que toca sozinha) é `cueId`, em qualquer lista. */
export function waitFor(waits: StepState['waits'], cueId: string): PendingWaitView | null {
  return Object.values(waits).find((view) => view.targetId === cueId) ?? null
}
