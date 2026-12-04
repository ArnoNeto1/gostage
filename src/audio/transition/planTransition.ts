import type { AnalyzedRhythm } from '../../domain/rhythm'
import type { AssetRhythm, AssetWaveform, TagId } from '../../domain/types'
import { PREROLL_SECONDS, type FollowKind, type FollowPlan } from '../followPlan'
import { musicEnd, musicStart, pauseNear } from './energy'
import { DRIFT_BUDGET, MAX_TEMPO_DIFF, localAlign } from './localAlign'
import { phraseExit } from './phrases'
import { phaseDownbeats, snapToGrid, steadyWindow, type BeatGrid, type WindowMetrics } from './rhythmWindow'

// Planejador da troca do "Emendar inteligente" (função pura, testada em tests/planTransition.test.ts e
// tests/planTransitionLocal.test.ts). A partir das análises da faixa que sai (A) e da próxima (B), escolhe
// o jeito de trocar e os pontos de saída e de entrada. Na dúvida, um jeito mais simples; no pior caso, a
// emenda comum (sem plano).

/** Entrada alinhada na batida (`beat` e `cut`): aprovada no protótipo da Tarefa 1. */
export const ALIGNED_ENTRY = true
/** A troca começa no máximo este tempo (s) antes do ponto de hoje (fim − N s), nunca depois dele. */
export const EXIT_WINDOW_SECONDS = 16

/** A troca não começa nos primeiros segundos da região de A. */
const MIN_EXIT_OFFSET = 5
/** O andamento de A é medido desde este tempo (s) antes da janela de saída até o fim. */
const EXIT_METRICS_LEAD = 8
/** O andamento de B é medido nos primeiros segundos depois do começo dela (sem passar do fim da região). */
const ENTRY_METRICS_SECONDS = 20
/** Na batida, B entra no primeiro tempo forte (sem ele, na primeira batida) até este tempo (s) depois do começo dela. */
const ENTRY_SEARCH_SECONDS = 8
/** A mais curta que isto (s, até o fim musical) não escolhe o momento. */
const MIN_LENGTH_A = 30
/** B precisa tocar a troca (N s) e mais isto (s). */
const MIN_EXTRA_B = 4
/** Oitavas da próxima contra A: o mesmo andamento, o dobro ou a metade (no empate, vale a primeira). */
const OCTAVES = [1, 2, 0.5]
/** Compasso da próxima (no andamento igualado) contra o de A: metade, o mesmo ou o dobro. */
const BAR_RATIOS = [0.5, 1, 2]
/** A troca acaba ao menos este tempo (s) antes do fim da região de A. */
const END_MARGIN = 0.05
/** O corte na batida dura um tempo de A, entre estes limites (s). */
const CUT_MIN = 0.25
const CUT_MAX = 0.75
/** Folga para arredondamento de ponto flutuante (s). */
const EPSILON = 1e-6

/** Uma das faixas da troca: a análise e a região que toca (s, no arquivo). */
export interface TransitionSide {
  cueId: string
  rhythm: AssetRhythm | null | undefined
  waveform: AssetWaveform | null | undefined
  /** Trim In (ou 0). */
  regionStart: number
  /** Trim Out (ou a duração). */
  regionEnd: number
  /** O operador marcou o Trim In: B entra nele, e não no começo musical. */
  trimmedIn: boolean
  /** O operador marcou o Trim Out: A acaba nele, e não no fim musical. */
  trimmedOut: boolean
  tag: TagId
}

export type PlanReason =
  | 'pending-a'
  | 'pending-b'
  | 'failed-a'
  | 'failed-b'
  | 'hymn'
  | 'hymn-next'
  | 'short'
  | 'no-exit'
  | 'no-beat-a'
  | 'no-beat-b'
  | 'no-beat-both'
  | 'unaligned'
  | 'tempo'
  | 'meter'
  | 'drift'
  | 'unsteady'
  | 'match'

/** O que o editor mostra: o jeito, o motivo, os andamentos medidos e quando a troca começa. */
export interface PlanSummary {
  kind: FollowKind
  reason: PlanReason
  bpmA: number | null
  bpmB: number | null
  /** `regionEnd − exitAt` de A; `null` na emenda comum. */
  secondsBeforeEnd: number | null
  /** A velocidade da próxima na troca (`FollowPlan.rate`); 1 sem igualar o andamento e na emenda comum. */
  rate: number
}

interface PlanResult {
  plan: FollowPlan | null
  summary: PlanSummary
}

interface Analysis {
  rhythm: AnalyzedRhythm
  waveform: AssetWaveform
}

/** Andamento e compasso firmes de um trecho (`confidence` `beat`). */
interface FirmBeat {
  bpm: number
  beatsPerBar: number
  barSeconds: number
  grid: BeatGrid
}

/** Troca alinhada: o jeito, o motivo, a duração (s), a velocidade de B e a oitava k dela (1 no corte). */
interface AlignedChoice {
  kind: 'beat' | 'cut'
  reason: PlanReason
  crossfade: number
  rate: number
  octave: number
}

function plain(reason: PlanReason, bpmA: number | null = null, bpmB: number | null = null): PlanResult {
  return { plan: null, summary: { kind: 'plain', reason, bpmA, bpmB, secondsBeforeEnd: null, rate: 1 } }
}

/**
 * A análise da faixa, ou por que ainda não há. Ritmo pulado ou falho vale antes de forma de onda
 * faltando: um áudio longo demais fica com o ritmo pulado e nunca ganha a forma de onda.
 */
function analysisOf(side: TransitionSide): Analysis | 'pending' | 'failed' {
  const { rhythm, waveform } = side
  if (rhythm?.status === 'analyzed') return waveform ? { rhythm, waveform } : 'pending'
  return rhythm ? 'failed' : 'pending'
}

function firmBeat(metrics: WindowMetrics): FirmBeat | null {
  const { bpm, beatsPerBar, barSeconds, grid } = metrics
  if (metrics.confidence !== 'beat' || bpm === null || beatsPerBar === null || barSeconds === null || grid === null) return null
  return { bpm, beatsPerBar, barSeconds, grid }
}

/**
 * Saída alinhada: o fim de frase de A levado à grade (tempo forte), sem passar de `latest` (o ponto de
 * hoje, ou o fim do trecho firme menos N s). `null` sem tempo forte entre `from` e `latest`.
 */
function beatExit(a: Analysis, from: number, latest: number, beat: FirmBeat, metrics: WindowMetrics): number | null {
  // Candidatos na fase da janela; os compassos contam dos tempos fortes do modelo (phrases.ts).
  const exit = phraseExit(a.rhythm, a.waveform, from, latest, latest, beat.barSeconds, phaseDownbeats(a.rhythm, metrics))
  if (exit === null) return null
  const snapped = snapToGrid(exit, beat.grid)
  // A grade pode levar o tempo forte uns ms para depois do limite: aí vale o do compasso anterior.
  return snapped > latest + EPSILON ? snapped - beat.barSeconds : Math.min(snapped, latest)
}

/**
 * Entrada alinhada: o primeiro tempo forte de B entre `from` (começo dela ou do trecho firme) e `to`
 * (8 s depois do começo dela, ou o fim do trecho firme menos N s); sem ele, a primeira batida aí. Levado
 * à grade, sem passar para antes do Trim In. Só vale até `latestStart`, para B ainda tocar a troca e
 * mais 4 s; `null` sem isso.
 */
function beatEntry(
  rhythm: AnalyzedRhythm,
  from: number,
  to: number,
  regionStart: number,
  latestStart: number,
  beat: FirmBeat,
  metrics: WindowMetrics,
): number | null {
  const near = (t: number): boolean => t >= from && t <= to
  const first = phaseDownbeats(rhythm, metrics).find(near) ?? rhythm.beats.find(near)
  if (first === undefined) return null
  const at = Math.max(regionStart, snapToGrid(first, beat.grid))
  return at <= latestStart ? at : null
}

/** Corte na batida: curto (um tempo de A, entre 0,25 e 0,75 s), no tempo forte de B, na velocidade normal. */
function cutChoice(beatA: FirmBeat, reason: PlanReason): AlignedChoice {
  return { kind: 'cut', reason, crossfade: Math.min(CUT_MAX, Math.max(CUT_MIN, 60 / beatA.bpm)), rate: 1, octave: 1 }
}

/**
 * Com as duas na batida: `beat` (compassos inteiros de A, até N) se os compassos casam e os andamentos
 * diferem até 8%; senão `cut`, curto (um tempo de A), no tempo forte de B. A conta usa a oitava k de B que
 * deixa `r = bpmA·k / bpmB` mais perto de 1: B a `r` toca a `bpmA·k`. Na batida, B fica na velocidade
 * normal se as batidas se afastam até 30 ms no fim da troca; senão, toca a `r` (`rate`) durante ela.
 */
function alignedKind(beatA: FirmBeat, beatB: FirmBeat, followSeconds: number, room: number): AlignedChoice {
  const ratio = (k: number): number => (beatA.bpm * k) / beatB.bpm
  const k = OCTAVES.reduce((best, octave) => (Math.abs(ratio(octave) - 1) < Math.abs(ratio(best) - 1) ? octave : best))
  const rate = ratio(k)
  if (!BAR_RATIOS.includes(beatB.beatsPerBar / (k * beatA.beatsPerBar))) return cutChoice(beatA, 'meter')
  if (Math.abs(rate - 1) > MAX_TEMPO_DIFF) return cutChoice(beatA, 'tempo')
  const longest = Math.min(followSeconds, room)
  const bars = Math.floor(longest / beatA.barSeconds + EPSILON)
  if (bars < 1) return cutChoice(beatA, 'drift')
  const crossfade = Math.min(bars * beatA.barSeconds, longest)
  // Na velocidade normal, a defasagem cresce |r − 1| s a cada segundo de troca.
  return { kind: 'beat', reason: 'match', crossfade, rate: Math.abs(rate - 1) * crossfade <= DRIFT_BUDGET ? 1 : rate, octave: k }
}

/**
 * Confere as invariantes do plano (nunca depois do ponto de hoje, a próxima dura a troca também na
 * velocidade dela, velocidade positiva, sem NaN); fora delas, a emenda comum. Exportada para os testes.
 */
export function finish(
  a: TransitionSide,
  b: TransitionSide,
  todayPoint: number,
  plan: FollowPlan,
  reason: PlanReason,
  bpmA: number | null,
  bpmB: number | null,
): PlanResult {
  const { exitAt, crossfade, startAt, rate } = plan
  const valid =
    [exitAt, crossfade, startAt, rate].every((value) => Number.isFinite(value)) &&
    exitAt >= a.regionStart &&
    exitAt <= todayPoint &&
    crossfade > 0 &&
    rate > 0 &&
    exitAt + crossfade <= a.regionEnd &&
    startAt >= b.regionStart &&
    startAt < b.regionEnd &&
    startAt + crossfade <= b.regionEnd &&
    startAt + crossfade * rate <= b.regionEnd
  if (!valid) return plain('short', bpmA, bpmB)
  return { plan, summary: { kind: plan.kind, reason, bpmA, bpmB, secondsBeforeEnd: a.regionEnd - exitAt, rate: plan.rate } }
}

/** Como e onde A passa para B; `plan === null` = a emenda comum. `followSeconds` = o N da emenda. */
export function planTransition(
  a: TransitionSide,
  b: TransitionSide,
  followSeconds: number,
  aligned: boolean = ALIGNED_ENTRY,
): { plan: FollowPlan | null; summary: PlanSummary } {
  // O hino toca sempre inteiro: não sai antes do fim nem entra num tempo forte, acelerado ou freado.
  if (a.tag === 'hino') return plain('hymn')
  if (b.tag === 'hino') return plain('hymn-next')
  const analysisA = analysisOf(a)
  if (analysisA === 'pending') return plain('pending-a')
  if (analysisA === 'failed') return plain('failed-a')
  const analysisB = analysisOf(b)
  if (analysisB === 'pending') return plain('pending-b')
  if (analysisB === 'failed') return plain('failed-b')

  const numbers = [followSeconds, a.regionStart, a.regionEnd, b.regionStart, b.regionEnd]
  if (!(followSeconds > 0) || !numbers.every((value) => Number.isFinite(value))) return plain('short')
  // Com Trim Out marcado vale o do operador; senão, o fim musical (sem silêncio nem cauda baixa).
  const endA = a.trimmedOut ? a.regionEnd : musicEnd(analysisA.waveform, a.regionStart, a.regionEnd)
  const todayPoint = endA - Math.min(followSeconds, (endA - a.regionStart) / 2)
  const startBase = b.trimmedIn ? b.regionStart : musicStart(analysisB.waveform, b.regionStart, b.regionEnd)
  if (endA - a.regionStart < MIN_LENGTH_A || b.regionEnd - startBase < followSeconds + MIN_EXTRA_B) return plain('short')

  const windowStart = Math.max(a.regionStart + MIN_EXIT_OFFSET, todayPoint - EXIT_WINDOW_SECONDS)
  // O andamento é medido no trecho firme perto da troca (o fim de A, o começo de B), não na janela toda.
  const metricsA = steadyWindow(analysisA.rhythm, windowStart - EXIT_METRICS_LEAD, endA, 'end').metrics
  const metricsB = steadyWindow(analysisB.rhythm, startBase, Math.min(startBase + ENTRY_METRICS_SECONDS, b.regionEnd), 'start').metrics
  const beatA = firmBeat(metricsA)
  const beatB = firmBeat(metricsB)
  // Lado com batida clara onde a troca precisa dela (o fim de A, o começo de B).
  let clearA = beatA !== null
  let clearB = beatB !== null
  if (aligned && beatA && beatB) {
    // A troca fica no trecho firme: saída depois do começo dele e N s antes do fim (a troca dura até N s).
    const exitFrom = Math.max(windowStart, metricsA.steadyFrom ?? windowStart)
    const exitLatest = Math.min(todayPoint, (metricsA.steadyTo ?? todayPoint) - followSeconds)
    const exitAt = beatExit(analysisA, exitFrom, exitLatest, beatA, metricsA)
    // Como na conta de `short`: depois de entrar, B toca a troca (N s) e mais 4 s.
    const latestStart = b.regionEnd - (followSeconds + MIN_EXTRA_B)
    const entryFrom = Math.max(startBase, metricsB.steadyFrom ?? startBase)
    const entryTo = Math.min(startBase + ENTRY_SEARCH_SECONDS, (metricsB.steadyTo ?? Infinity) - followSeconds)
    const startAt = beatEntry(analysisB.rhythm, entryFrom, entryTo, b.regionStart, latestStart, beatB, metricsB)
    if (exitAt !== null && startAt !== null) {
      const choice = alignedKind(beatA, beatB, followSeconds, a.regionEnd - exitAt - END_MARGIN)
      const plan: FollowPlan = {
        kind: choice.kind,
        exitAt,
        crossfade: choice.crossfade,
        startAt,
        preroll: PREROLL_SECONDS,
        rate: choice.rate,
        nextCueId: b.cueId,
      }
      if (choice.kind === 'cut') return finish(a, b, todayPoint, plan, choice.reason, beatA.bpm, beatB.bpm)
      // Na batida, a velocidade e a fase vêm do trecho da troca (localAlign.ts). Sem trecho firme, ou com os
      // andamentos dele longe demais, corte na saída e na entrada pelas janelas.
      const local = localAlign(
        { rhythm: analysisA.rhythm, exitAt, beatsPerBar: beatA.beatsPerBar, barSeconds: beatA.barSeconds, todayPoint },
        { rhythm: analysisB.rhythm, metrics: metricsB, from: entryFrom, to: entryTo, regionStart: b.regionStart, latestStart },
        choice,
      )
      if (local.kind === 'beat') return finish(a, b, todayPoint, { ...plan, ...local }, choice.reason, beatA.bpm, beatB.bpm)
      const cut = cutChoice(beatA, local.reason)
      return finish(a, b, todayPoint, { ...plan, kind: cut.kind, crossfade: cut.crossfade, rate: cut.rate }, cut.reason, beatA.bpm, beatB.bpm)
    }
    // Sem tempo forte para sair, ou sem entrada que caiba em B: na frase, como se aquele lado não tivesse batida.
    clearA = exitAt !== null
    clearB = startAt !== null
  }

  // Suave na frase: no fim de frase de A (com batida) ou numa pausa, sem alinhar as batidas.
  const phraseEnd = beatA
    ? phraseExit(analysisA.rhythm, analysisA.waveform, windowStart, todayPoint, todayPoint, beatA.barSeconds, phaseDownbeats(analysisA.rhythm, metricsA))
    : null
  const exitAt = phraseEnd ?? pauseNear(analysisA.waveform, windowStart, todayPoint, todayPoint)
  if (exitAt === null) return plain('no-exit', metricsA.bpm, metricsB.bpm)
  const reason: PlanReason = clearA && clearB ? 'unaligned' : clearA ? 'no-beat-b' : clearB ? 'no-beat-a' : 'no-beat-both'
  const crossfade = Math.min(followSeconds, a.regionEnd - exitAt - END_MARGIN)
  const plan: FollowPlan = { kind: 'phrase', exitAt, crossfade, startAt: startBase, preroll: 0, rate: 1, nextCueId: b.cueId }
  return finish(a, b, todayPoint, plan, reason, metricsA.bpm, metricsB.bpm)
}
