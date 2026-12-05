import type { AnalyzedRhythm } from '../../domain/rhythm'
import { localGrid, snapToGrid, type BeatGrid, type LocalGrid } from './rhythmWindow'

// Pontos e velocidade da troca alinhada pelas grades locais (funções puras, testadas em tests/localAlign.test.ts
// e, pelo planejador inteiro, em tests/planTransitionEnd.test.ts e tests/planTransitionLocal.test.ts). As
// janelas de 14–30 s (planTransition.ts) escolhem o jeito, a oitava de B e os tempos fortes do modelo; o
// tempo forte de saída D, o primeiro tempo forte de B e a velocidade saem de grades locais, só das batidas do
// trecho que soa junto. Pela média da janela, o plano errava a batida em 25–100 ms quando a música muda de
// andamento, freia ou tem pausa perto da troca.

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
/** O trecho de A começa este tempo (s) antes da saída. */
const EXIT_LEAD = 1
/**
 * Todo trecho cobre ao menos isto de tempos do lado dele (pelo período da janela): numa troca curta (o corte,
 * um compasso lento ou N curto), o trecho cresce (A para trás, B para a frente) e a grade local ainda tem batidas.
 */
const MIN_SPAN_BEATS = 8
/** Folga para arredondamento de ponto flutuante (s). */
const EPSILON = 1e-6
/**
 * A saída que passa do ponto de hoje até isto (s) passou por arredondamento (as marcas vêm em float32): ela
 * fica no ponto de hoje, e o tempo forte erra no máximo isto, inaudível. Mais que isto, volta um compasso.
 */
export const ROUNDING_SLACK = 1e-4

/** A faixa que sai: o ritmo, o tempo forte de saída, o compasso, o período da janela e os limites da troca. */
export interface ExitSide {
  rhythm: AnalyzedRhythm
  /** O tempo forte de saída D pelas janelas (planTransition.ts); a grade do trecho da troca o acerta. */
  downbeat: number
  beatsPerBar: number
  /** O período da janela (s): o trecho local tem ao menos 8 tempos dele. */
  period: number
  /** O ponto de hoje: a saída nunca passa dele (D pode passar, pela anacruse de B). */
  todayPoint: number
  /** A troca dura até isto (s, o N da emenda)... */
  longest: number
  /** ...e acaba até aqui (s, no arquivo: o fim de A menos a margem). */
  end: number
}

/** A próxima pela grade local do trecho dela: a anacruse (s, do começo dela ao primeiro tempo forte) e o período (s). */
export interface EntrySide {
  lead: number
  period: number
}

/** A troca "Na batida": onde começa (s, em A), quanto dura (s), a velocidade de B e os compassos inteiros de A depois de D. */
export interface BeatTrade {
  exitAt: number
  crossfade: number
  rate: number
  bars: number
}

/** A troca "Na batida" pelas janelas (planTransition.ts) e a oitava k de B. */
export interface WindowTrade extends BeatTrade {
  octave: number
}

/**
 * A troca pelo trecho dela; corte quando os andamentos locais ficam longe (`tempo`) ou sem compasso inteiro
 * (`drift`); frase quando o trecho de A na troca não é firme.
 */
export type LocalAlign =
  | { kind: 'beat'; exitAt: number; crossfade: number; rate: number }
  | { kind: 'cut'; reason: 'tempo' | 'drift' }
  | { kind: 'phrase' }

/**
 * Trecho firme: tem grade local, as batidas a até 40 ms dela (no máximo uma entre 40 e 70 ms, nenhuma além)
 * e nenhuma pausa (até 2,2 tempos).
 */
export function isSteady(local: LocalGrid | null): local is LocalGrid {
  if (local === null || local.maxGapBeats > MAX_GAP_BEATS || local.maxResidual > MAX_NOISY_RESIDUAL) return false
  return local.residuals.filter((residual) => residual > MAX_RESIDUAL).length <= NOISY_BEATS
}

/**
 * A grade local do trecho de A que soa na troca, [exitAt − 1, exitAt + crossfade], que começa ao menos 8
 * tempos (pelo período `period` da janela) antes do fim dele; `null` se o trecho não é firme.
 */
export function exitGrid(rhythm: AnalyzedRhythm, exitAt: number, crossfade: number, period: number): BeatGrid | null {
  const end = exitAt + crossfade
  const local = localGrid(rhythm, Math.min(exitAt - EXIT_LEAD, end - MIN_SPAN_BEATS * period), end)
  return isSteady(local) ? local.grid : null
}

/**
 * A grade local do trecho de B que soa na troca, do começo dela (`startBase`) até `span` s depois (a troca na
 * velocidade dela) e mais 8 tempos (pelo período `period` da janela); `null` se o trecho não é firme.
 */
export function entryGrid(rhythm: AnalyzedRhythm, startBase: number, span: number, period: number): BeatGrid | null {
  const local = localGrid(rhythm, startBase, startBase + span + MIN_SPAN_BEATS * period)
  return isSteady(local) ? local.grid : null
}

/**
 * D do corte: o ponto da grade local de A mais perto do tempo forte de saída, sem passar do ponto de hoje (a
 * grade pode levá-lo uns ms para depois: aí vale o do compasso anterior).
 */
export function exitPoint(downbeat: number, grid: BeatGrid, beatsPerBar: number, todayPoint: number): number {
  const snapped = snapToGrid(downbeat, grid)
  return snapped > todayPoint + EPSILON ? snapped - beatsPerBar * grid.period : Math.min(snapped, todayPoint)
}

/**
 * A troca "Na batida" em volta do tempo forte D de A, onde cai o primeiro tempo forte de B: começa com a
 * anacruse de B (`lead` s de B antes dele) e acaba num tempo forte de A, com o maior número de compassos
 * inteiros (de `bar` s, até `cap`) depois de D que deixa a troca em até `longest` s e sem passar de `end`. A
 * anacruse conta na menor das duas velocidades (1 ou `ratio`), para os compassos não dependerem dela. B fica
 * na velocidade normal se as batidas se afastam até 30 ms no fim da troca; senão, toca a `ratio`. `null` sem
 * um compasso inteiro.
 */
export function beatTrade(D: number, lead: number, bar: number, ratio: number, longest: number, end: number, cap = Infinity): BeatTrade | null {
  const bars = Math.min(cap, Math.floor(Math.min(longest - lead / Math.min(1, ratio), end - D) / bar + EPSILON))
  if (bars < 1) return null
  // Na velocidade normal, a defasagem cresce |r − 1| s a cada segundo depois de D, onde as batidas se encontram.
  const rate = Math.abs(ratio - 1) * bars * bar <= DRIFT_BUDGET ? 1 : ratio
  return { exitAt: D - lead / rate, crossfade: bars * bar + lead / rate, rate, bars }
}

/**
 * A troca "Na batida" pelas grades locais, nesta ordem:
 * 1. o trecho de A que soa na troca pelas janelas precisa ser firme;
 * 2. a velocidade k · período local de B / período local de A, com as regras de sempre: mais de 8% longe de
 *    1 corta (`tempo`);
 * 3. D no ponto da grade local de A, e a troca em volta dele (`beatTrade`), com compassos do período local e
 *    no máximo os das janelas; sem um compasso inteiro, corte (`drift`). D pode passar do ponto de hoje, pela
 *    anacruse de B; a saída não: se a grade a leva para depois dele, vale o tempo forte do compasso anterior.
 * Sem o trecho de A firme, frase: um final que freia (comum em cerimônia) não vira um corte seco antes do fim.
 */
export function localAlign(a: ExitSide, b: EntrySide, trade: WindowTrade): LocalAlign {
  const grid = exitGrid(a.rhythm, trade.exitAt, trade.crossfade, a.period)
  if (!grid) return { kind: 'phrase' }
  const ratio = (trade.octave * b.period) / grid.period
  if (Math.abs(ratio - 1) > MAX_TEMPO_DIFF) return { kind: 'cut', reason: 'tempo' }
  const bar = a.beatsPerBar * grid.period
  const around = (D: number): BeatTrade | null => beatTrade(D, b.lead, bar, ratio, a.longest, a.end, trade.bars)
  const D = snapToGrid(a.downbeat, grid)
  let local = around(D)
  if (local && local.exitAt > a.todayPoint + ROUNDING_SLACK) local = around(D - bar)
  if (!local) return { kind: 'cut', reason: 'drift' }
  return { kind: 'beat', exitAt: Math.min(local.exitAt, a.todayPoint), crossfade: local.crossfade, rate: local.rate }
}
