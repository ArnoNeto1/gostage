// Alinhamento da próxima faixa à que sai, na entrada "na batida" e no "corte na batida". Os números
// vêm do protótipo da Tarefa 1 (Chromium, <audio> + MediaElementSource): a próxima começa muda, o
// vigia mede a defasagem pelas posições das duas (currentTime, ruído de ~1 ms) e a acerta com uma
// busca, se estiver longe, e um empurrão breve de velocidade, como o "nudge" do DJ.

/** Defasagem (s) acima da qual a próxima busca o ponto certo em vez de ser empurrada. */
export const SEEK_THRESHOLD = 0.08
/** A busca leva este tempo (s) para concluir: ela mira onde o alvo vai estar então. */
export const SEEK_LEAD = 0.06
/** Empurrão de velocidade (fração): com 10%, 10 de 10 trocas alinharam em 10–17 passos; com 5%, uma oscilava. */
export const NUDGE_RATE = 0.1
/** Defasagem (s) aceita como alinhada. */
export const ALIGN_TOLERANCE = 0.008
/** O alinhamento continua até este tempo (s) depois do ponto da troca; então acaba, alinhada ou não. */
export const NUDGE_AFTER_EXIT = 1
/** A troca é agendada no relógio do áudio quando faltam até este tempo (s) para o ponto: dois passos do vigia. */
export const SCHEDULE_LEAD = 0.045
/** Busca só até este tempo (s) antes do ponto (depois ela não acabaria a tempo): dali em diante, só empurra. */
export const SEEK_CUTOFF = 0.4
/** O play() da próxima é pedido este tempo (s) antes da hora dela: ele leva 12–19 ms para começar a soar. */
export const PLAY_LEAD = 0.03

export interface AlignInput {
  /** Posição da faixa que sai (s, no arquivo). */
  aPosition: number
  /** Posição da próxima (s, no arquivo). */
  bPosition: number
  /** Ponto da troca na que sai (s). */
  exitAt: number
  /** Ponto da próxima que soa junto de `exitAt` (s). */
  startAt: number
  /** A próxima está no meio de uma busca. */
  bSeeking: boolean
  /** Velocidade atual da próxima. */
  rate: number
  /** Velocidade base da próxima na troca (`plan.rate`: o andamento igualado ao de A); sem ela, 1. */
  baseRate?: number
}

export type AlignAction = { kind: 'wait' } | { kind: 'seek'; to: number } | { kind: 'rate'; rate: number } | { kind: 'done' }

/**
 * Um passo do alinhamento, com a próxima já tocando. Ela anda `base` s a cada segundo de A e deveria
 * estar em `startAt + (aPosition − exitAt)·base`; a defasagem é quanto ela está adiantada (+) ou atrasada (−).
 * - `NUDGE_AFTER_EXIT` depois do ponto: acabou. Busca em andamento: espera.
 * - Longe (mais de 80 ms) e ainda antes de `exitAt − 0,4`: busca o alvo, à frente o que ele anda em 60 ms.
 * - Fora da tolerância (mais de 8 ms): empurra a partir da base (`base·0,9` adiantada, `base·1,1` atrasada).
 * - Alinhada: a velocidade volta à base; depois disso, antes do ponto espera, e a partir dele acaba.
 */
export function alignStep(input: AlignInput): AlignAction {
  const { aPosition, exitAt } = input
  const base = input.baseRate ?? 1
  if (aPosition >= exitAt + NUDGE_AFTER_EXIT) return { kind: 'done' }
  if (input.bSeeking) return { kind: 'wait' }
  const target = input.startAt + (aPosition - exitAt) * base
  const error = input.bPosition - target
  if (Math.abs(error) > SEEK_THRESHOLD && aPosition < exitAt - SEEK_CUTOFF) return { kind: 'seek', to: target + SEEK_LEAD * base }
  if (Math.abs(error) > ALIGN_TOLERANCE) return { kind: 'rate', rate: base * (error > 0 ? 1 - NUDGE_RATE : 1 + NUDGE_RATE) }
  if (input.rate !== base) return { kind: 'rate', rate: base }
  return aPosition >= exitAt ? { kind: 'done' } : { kind: 'wait' }
}
