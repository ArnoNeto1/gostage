import { CUE_DEBOUNCE_MS } from '../audio/constants'

// Travas de toque duplo do roteiro. O TOCAR tem uma trava só para todas as abas: dois toques em 400 ms
// disparam UMA linha, nunca a atual e a seguinte (nem a da aba de antes e a da nova). Os disparos
// automáticos (emenda, fim da Esperar) de uma lista só são barrados por um disparo da mesma lista: o TOCAR
// na Entrada nunca deixa a Festa ou a Pausa em silêncio, e a emenda da Festa não barra o TOCAR da Entrada.

export interface FireGuard {
  /**
   * TOCAR (e "Tocar juntas") na lista da aba aberta: barrado por outro TOCAR em 400 ms (qualquer aba) ou
   * por um disparo automático da mesma lista. Passando, segura os dois.
   */
  manual(listId: string): boolean
  /**
   * TOCAR que só sai da repetição do trecho (não toca nada): barrado como o TOCAR, mas só segura outro
   * TOCAR. A emenda e a Esperar passam, senão a faixa acabaria em silêncio.
   */
  manualExit(listId: string): boolean
  /** Disparo automático da lista: barrado só por um disparo da mesma lista em 400 ms. Passando, segura a lista. */
  auto(listId: string): boolean
  /** O motor já confirmou a troca da lista: segura a lista, sem barrar nada. */
  spend(listId: string): void
}

export function createFireGuard(windowMs: number = CUE_DEBOUNCE_MS, clock: () => number = () => performance.now()): FireGuard {
  let lastManual: number | undefined
  /** O último disparo de cada lista (TOCAR, emenda, Esperar, compromisso da troca). */
  const lastByList = new Map<string, number>()
  const recent = (at: number | undefined, now: number): boolean => at !== undefined && now - at < windowMs

  return {
    manual(listId) {
      const now = clock()
      if (recent(lastManual, now) || recent(lastByList.get(listId), now)) return false
      lastManual = now
      lastByList.set(listId, now)
      return true
    },
    manualExit(listId) {
      const now = clock()
      if (recent(lastManual, now) || recent(lastByList.get(listId), now)) return false
      lastManual = now
      return true
    },
    auto(listId) {
      const now = clock()
      if (recent(lastByList.get(listId), now)) return false
      lastByList.set(listId, now)
      return true
    },
    spend(listId) {
      lastByList.set(listId, clock())
    },
  }
}
