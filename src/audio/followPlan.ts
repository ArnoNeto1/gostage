import { MICRO_FADE } from './constants'
import { followCrossfade } from './decisions'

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
  /**
   * Velocidade da próxima na troca (o tom fica): em `beat`, a que iguala o andamento dela ao de A (até
   * ±8%); 1 = sem igualar (sempre, nos outros jeitos). Depois da troca, ela volta a 1 aos poucos.
   */
  rate: number
  /** Para quem o plano foi feito (a emenda confere na hora). */
  nextCueId: string
}

/** O vigia que só chega depois do ponto do plano ainda cumpre o plano até este atraso (s). */
export const FOLLOW_LATE_TOLERANCE = 0.25

/** `beat` e `cut`: a próxima entra no tempo da que sai (abre muda `preroll` s antes da troca e se alinha). */
export const isAlignedPlan = (plan: FollowPlan): boolean => plan.kind === 'beat' || plan.kind === 'cut'

/** Hora de emendar: quanto dura a troca e o plano que ela cumpre (`null` = a emenda comum). */
export interface FollowDue {
  crossfade: number
  plan: FollowPlan | null
}

/**
 * Vigia da emenda, a cada passo do canal que toca. `null` = ainda não é hora.
 * - Sem plano, a regra de hoje: faltando `followSeconds`, a troca dura o que falta (nunca menos de 20 ms).
 * - Com plano, avisa em `exitAt` (`phrase`) ou no começo do pré-rolo, `exitAt − preroll` (`beat` e `cut`:
 *   a próxima abre muda e se alinha), e a troca dura a do plano. Se o vigia só chega depois desse ponto
 *   `+ FOLLOW_LATE_TOLERANCE` (o operador pulou para além dele), vale a regra de hoje, sem plano.
 * - Plano cuja troca passa do fim da região do canal (`position + remaining`; o Trim mudou depois do
 *   plano) não vale: a regra de hoje.
 */
export function followDue(args: {
  followSeconds: number
  plan: FollowPlan | null
  position: number
  regionLength: number
  remaining: number
}): FollowDue | null {
  const { plan, position } = args
  if (plan && plan.exitAt + plan.crossfade <= position + args.remaining) {
    const due = isAlignedPlan(plan) ? plan.exitAt - plan.preroll : plan.exitAt
    if (position < due) return null
    if (position <= due + FOLLOW_LATE_TOLERANCE) return { crossfade: plan.crossfade, plan }
  }
  const crossfade = followCrossfade(args.followSeconds, args.regionLength, args.remaining)
  return crossfade === null ? null : { crossfade: Math.max(crossfade, MICRO_FADE), plan: null }
}
