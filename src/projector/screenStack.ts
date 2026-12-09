import type { CueScreen } from '../domain/types'

// Quem ocupa o telão (regra única): o que foi disparado por último e ainda está ativo. Quando ele acaba,
// volta o anterior que segue ativo; sem nada ativo, a tela fixa. O Apagar telão só cobre tudo com a tela
// fixa e, ao desligar, mostra de novo o que estava. Funções puras: quem mostra é outra camada.

/** Uma coisa ativa no telão. `id` = a linha do roteiro (foto, sequência) ou o disparo (vídeo, imagem presa). */
export type ScreenEntry =
  | { kind: 'video'; id: string; channelId: string }
  | { kind: 'photo'; id: string; assetId: string }
  | { kind: 'slideshow'; id: string; assetIds: string[]; seconds: number; startedAt: number }
  | { kind: 'attached'; id: string; channelId: string; screen: CueScreen }

export interface ScreenStack {
  /** Do mais antigo ao mais recente (o último é o de cima). */
  entries: readonly ScreenEntry[]
  /** Apagar telão ligado: a tela fixa por cima de tudo. */
  blank: boolean
}

export const EMPTY_STACK: ScreenStack = Object.freeze({ entries: Object.freeze([]), blank: false })

/** Põe por cima; quem já estava (mesmo `id`) sai de onde estava e vai para cima. */
export function pushEntry(s: ScreenStack, e: ScreenEntry): ScreenStack {
  return { ...s, entries: [...s.entries.filter((x) => x.id !== e.id), e] }
}

/** Tira do telão (acabou ou foi parado); se estava por cima, volta o anterior ativo. */
export function removeEntry(s: ScreenStack, id: string): ScreenStack {
  return s.entries.some((x) => x.id === id) ? { ...s, entries: s.entries.filter((x) => x.id !== id) } : s
}

/** Parar tudo, Pânico e Abaixar e parar tudo: nada ativo (o Apagar telão continua como está). */
export function clearStack(s: ScreenStack): ScreenStack {
  return { ...s, entries: [] }
}

export function toggleBlank(s: ScreenStack): ScreenStack {
  return { ...s, blank: !s.blank }
}

/** O que está à mostra; `null` = a tela fixa (apagado ou nada ativo). */
export function visibleEntry(s: ScreenStack): ScreenEntry | null {
  return s.blank ? null : (s.entries[s.entries.length - 1] ?? null)
}
