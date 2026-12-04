import type { AnalyzedRhythm } from '../../domain/rhythm'
import {
  firstOffGrid,
  localGrid,
  phaseDownbeats,
  snapToGrid,
  type BeatGrid,
  type LocalGrid,
  type WindowMetrics,
} from './rhythmWindow'

// Ajuste fino da troca "Na batida" (função pura, testada em tests/localAlign.test.ts e
// tests/planTransitionLocal.test.ts). As janelas de 14–30 s (planTransition.ts) escolhem o jeito, a oitava
// de B e a troca em compassos inteiros de A; a velocidade e a fase saem de grades locais, só das batidas
// do trecho que soa junto. Pela média da janela, o plano errava a batida em 25–100 ms quando a música
// muda de andamento, freia ou tem pausa perto da troca.

/** Andamentos (também em dobro ou metade) que diferem mais que isto não soam juntos, nem igualados. */
export const MAX_TEMPO_DIFF = 0.08
/** Na velocidade normal, as batidas se afastam: até isto (s) no fim da troca, a próxima não iguala o andamento. */
export const DRIFT_BUDGET = 0.03
/** Trecho firme: as batidas a até isto (s) da grade local... */
const MAX_RESIDUAL = 0.04
/**
 * ...menos esta quantidade de batidas, que podem ir até este outro limite (s): a batida de uma balada de
 * piano, cordas ou voz vem medida com ruído (20–30 ms), e uma só fora dos 40 ms não faz o trecho oscilar...
 */
const NOISY_BEATS = 1
const MAX_NOISY_RESIDUAL = 0.07
/** ...e sem pausa: no máximo isto de tempos entre duas batidas (uma batida pulada passa). */
const MAX_GAP_BEATS = 2.2
/** O trecho de B vai deste tempo (s) antes do tempo forte até este depois do fim da troca em B. */
const ENTRY_LEAD = 0.2
const ENTRY_TAIL = 0.5
/** O trecho de A começa este tempo (s) antes da saída. */
const EXIT_LEAD = 1
/**
 * Todo trecho cobre ao menos isto de tempos do lado dele (pelo período da janela): numa troca de um compasso
 * lento, ou com N curto, o trecho cresce (A para trás, B para a frente) e a grade local ainda tem batidas.
 */
const MIN_SPAN_BEATS = 8
/** Folga para arredondamento de ponto flutuante (s). */
const EPSILON = 1e-6

/** A faixa que sai: o ritmo, a saída pelas janelas, o compasso dela e o limite da saída. */
export interface ExitSide {
  rhythm: AnalyzedRhythm
  exitAt: number
  /** Tempos por compasso e a duração do compasso (s) pela janela. */
  beatsPerBar: number
  barSeconds: number
  /** O ponto de hoje: a saída nunca passa dele. */
  todayPoint: number
}

/** A próxima: o ritmo, a janela (fase dos tempos fortes), onde procurar a entrada e onde ela cabe. */
export interface EntrySide {
  rhythm: AnalyzedRhythm
  metrics: WindowMetrics
  /** Os tempos fortes candidatos ficam em [from, to] (os limites da entrada pela janela). */
  from: number
  to: number
  /** Trim In (ou 0): a entrada nunca fica antes dele. */
  regionStart: number
  /** A última entrada que ainda deixa B tocar a troca e mais 4 s. */
  latestStart: number
}

/** A troca "Na batida" pelas janelas: duração (compassos inteiros de A), velocidade provisória e oitava k de B. */
export interface WindowTrade {
  crossfade: number
  rate: number
  octave: number
}

/** A troca pelo trecho dela, ou por que ela vira corte (`unsteady`: sem trecho firme; `tempo`: andamentos locais longe). */
export type LocalAlign =
  | { kind: 'beat'; exitAt: number; startAt: number; crossfade: number; rate: number }
  | { kind: 'cut'; reason: 'unsteady' | 'tempo' }

const UNSTEADY: LocalAlign = { kind: 'cut', reason: 'unsteady' }

/**
 * Trecho firme: tem grade local, as batidas a até 40 ms dela (no máximo uma entre 40 e 70 ms, nenhuma além)
 * e nenhuma pausa (até 2,2 tempos).
 */
export function isSteady(local: LocalGrid | null): local is LocalGrid {
  if (local === null || local.maxGapBeats > MAX_GAP_BEATS || local.maxResidual > MAX_NOISY_RESIDUAL) return false
  return local.residuals.filter((residual) => residual > MAX_RESIDUAL).length <= NOISY_BEATS
}

/**
 * Entrada: o primeiro tempo forte de B (na fase da janela, em [from, to]) cujo trecho [d − 0,2, d + `span` +
 * 0,5] é firme, com `span` = o que B toca na troca (s); o trecho vai ao menos até 8 tempos de B depois de d.
 * Vale o ponto da grade local mais perto dele, sem ficar antes do Trim In; `null` sem tempo forte firme que
 * caiba até `latestStart`.
 */
function steadyEntry(b: EntrySide, span: number): { startAt: number; grid: BeatGrid } | null {
  const minimum = MIN_SPAN_BEATS * (b.metrics.grid?.period ?? 0)
  for (const downbeat of phaseDownbeats(b.rhythm, b.metrics)) {
    if (downbeat < b.from) continue
    if (downbeat > b.to || downbeat > b.latestStart) return null
    const local = localGrid(b.rhythm, downbeat - ENTRY_LEAD, downbeat + Math.max(span + ENTRY_TAIL, minimum))
    if (!isSteady(local)) continue
    const startAt = Math.max(b.regionStart, snapToGrid(downbeat, local.grid))
    return startAt <= b.latestStart ? { startAt, grid: local.grid } : null
  }
  return null
}

/**
 * Troca firme em A: a inteira se o trecho [exitAt − 1, exitAt + troca] é firme. Senão, compassos inteiros
 * (de `beatsPerBar` períodos locais) que acabam antes da primeira batida a mais de 40 ms da grade do trecho
 * [exitAt − 1, exitAt + 1 compasso], se ele e o trecho encurtado são firmes. `null` com menos de 1 compasso.
 * Cada trecho começa ao menos 8 tempos de A (pela janela) antes do fim dele.
 */
function steadyExit(a: ExitSide, crossfade: number): { crossfade: number; grid: BeatGrid } | null {
  const minimum = MIN_SPAN_BEATS * (a.barSeconds / a.beatsPerBar)
  const span = (length: number): LocalGrid | null =>
    localGrid(a.rhythm, Math.min(a.exitAt - EXIT_LEAD, a.exitAt + length - minimum), a.exitAt + length)
  const whole = span(crossfade)
  if (isSteady(whole)) return { crossfade, grid: whole.grid }
  const first = span(a.barSeconds)
  if (!isSteady(first)) return null
  const off = firstOffGrid(a.rhythm, first.grid, a.exitAt, a.exitAt + crossfade, MAX_RESIDUAL)
  if (off === null) return null
  const bar = a.beatsPerBar * first.grid.period
  const shorter = Math.min((Math.ceil((off - a.exitAt) / bar) - 1) * bar, crossfade)
  if (shorter < bar - EPSILON) return null
  const local = span(shorter)
  return isSteady(local) ? { crossfade: shorter, grid: local.grid } : null
}

/**
 * A troca "Na batida" pelo trecho dela, nesta ordem:
 * 1. a entrada de B no primeiro tempo forte com trecho firme (na velocidade provisória, a das janelas);
 * 2. o trecho de A firme, ou a troca encurtada para compassos inteiros antes de A sair da grade;
 * 3. a velocidade k · período local de B / período local de A, com as regras de sempre: mais de 8% longe
 *    de 1 corta (`tempo`); se na velocidade normal as batidas se afastam até 30 ms na troca, fica 1;
 * 4. a saída no ponto da grade local de A mais perto da escolhida, sem passar do ponto de hoje (senão, o do
 *    compasso anterior); a entrada no ponto da grade local de B.
 * Sem trecho firme num dos lados, corte (`unsteady`).
 */
export function localAlign(a: ExitSide, b: EntrySide, trade: WindowTrade): LocalAlign {
  const entry = steadyEntry(b, trade.crossfade * trade.rate)
  if (!entry) return UNSTEADY
  const exit = steadyExit(a, trade.crossfade)
  if (!exit) return UNSTEADY
  const ratio = (trade.octave * entry.grid.period) / exit.grid.period
  if (Math.abs(ratio - 1) > MAX_TEMPO_DIFF) return { kind: 'cut', reason: 'tempo' }
  // Na velocidade normal, a defasagem cresce |r − 1| s a cada segundo de troca.
  const rate = Math.abs(ratio - 1) * exit.crossfade <= DRIFT_BUDGET ? 1 : ratio
  // A grade local pode levar a saída uns ms para depois do ponto de hoje: aí vale a do compasso anterior.
  const snapped = snapToGrid(a.exitAt, exit.grid)
  const exitAt = snapped > a.todayPoint + EPSILON ? snapped - a.beatsPerBar * exit.grid.period : Math.min(snapped, a.todayPoint)
  return { kind: 'beat', exitAt, startAt: entry.startAt, crossfade: exit.crossfade, rate }
}
