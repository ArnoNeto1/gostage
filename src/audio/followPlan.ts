// Plano da troca do "Emendar inteligente": feito por transition/planTransition.ts a partir das
// análises da faixa que sai e da próxima, e cumprido pelo motor na hora da emenda.

/** Jeito de trocar: na batida, corte na batida, suave na frase ou a emenda comum (sem plano). */
export type FollowKind = 'beat' | 'cut' | 'phrase' | 'plain'

/** Nas trocas alinhadas (`beat` e `cut`), a próxima começa muda este tempo (s) antes da troca. */
export const PREROLL_SECONDS = 2

export interface FollowPlan {
  kind: Exclude<FollowKind, 'plain'>
  /** Posição (s, no arquivo) da faixa que sai em que a troca começa. */
  exitAt: number
  /** Duração da troca (s). */
  crossfade: number
  /** Posição (s, no arquivo) da próxima que soa junto de `exitAt`. */
  startAt: number
  /** `PREROLL_SECONDS` em `beat` e `cut`; 0 em `phrase`. */
  preroll: number
  /** Para quem o plano foi feito (a emenda confere na hora). */
  nextCueId: string
}
