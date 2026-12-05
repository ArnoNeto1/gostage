import type { AnalyzedRhythm } from '../../domain/rhythm'
import type { AssetRhythm, AssetWaveform, TagId } from '../../domain/types'
import { MICRO_FADE } from '../constants'
import { PREROLL_SECONDS, type FollowKind, type FollowPlan } from '../followPlan'
import { musicEnd, musicStart, pauseNear } from './energy'
import { MAX_TEMPO_DIFF, ROUNDING_SLACK, beatTrade, entryGrid, exitGrid, exitPoint, localAlign, type BeatTrade } from './localAlign'
import { phaseDownbeats, snapToGrid, steadyWindow, type BeatGrid, type WindowMetrics } from './rhythmWindow'

// Planejador da troca do "Emendar inteligente" (função pura, testada em tests/planTransition.test.ts,
// tests/planTransitionEnd.test.ts e tests/planTransitionLocal.test.ts). A partir das análises da faixa que
// sai (A) e da próxima (B), escolhe o jeito de trocar e os pontos de saída e de entrada: A toca quase até o
// fim (a troca fica perto do ponto de hoje, fim − N s) e B entra do começo dela. Na dúvida, um jeito mais
// simples; no pior caso, a emenda comum (sem plano).

/** Entrada alinhada na batida (`beat` e `cut`): aprovada no protótipo da Tarefa 1. */
export const ALIGNED_ENTRY = true

/** O andamento de A é medido desde este tempo (s) antes do ponto de hoje até o fim. */
const EXIT_METRICS_SECONDS = 24
/** O andamento de B é medido nos primeiros segundos depois do começo dela (sem passar do fim da região). */
const ENTRY_METRICS_SECONDS = 20
/** Na frase, a troca começa no máximo este tempo (s) antes do ponto de hoje. */
const PHRASE_EXIT_SECONDS = 2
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
/** O corte dura isto (s) e acaba no tempo forte: nele, A já saiu e B soa inteira, no tempo forte dela. */
const CUT_SECONDS = 0.08
/**
 * O primeiro tempo forte de B vale com esta folga (s) antes do começo dela e depois da janela: a marca do
 * modelo (quadros de 20 ms, com viés), o começo musical (bins de 50 ms) e o Trim In (à mão) erram uns ms.
 */
const ENTRY_SLACK = 0.06
/** A janela do primeiro tempo forte de B cobre ao menos isto de tempos dela (compasso de 2 tempos com anacruse de 2). */
const ENTRY_BEATS = 4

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
  | 'no-beat-a'
  | 'no-beat-b'
  | 'no-beat-both'
  | 'unaligned'
  | 'tempo'
  | 'meter'
  | 'drift'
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

/** Um lado com batida firme na janela: o ritmo, as métricas dela e o andamento e o compasso. */
interface Firm {
  rhythm: AnalyzedRhythm
  metrics: WindowMetrics
  beat: FirmBeat
}

/** A troca pelas janelas: na batida (a oitava k de B e a velocidade `r` que iguala os andamentos), ou corte e por quê. */
type WindowKind = { kind: 'beat'; octave: number; ratio: number } | { kind: 'cut'; reason: 'meter' | 'tempo' }

/** A troca alinhada e o motivo; sem ela, se cada lado tem o tempo forte firme de que ela precisa. */
type Aligned = { plan: FollowPlan; reason: PlanReason } | { clearA: boolean; clearB: boolean }

/** O que vale para a troca toda (s): o ponto de hoje, o fim de A (Trim Out ou fim musical), o começo de B e o N da emenda. */
interface Frame {
  todayPoint: number
  endA: number
  startBase: number
  followSeconds: number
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

/** O último (o mais perto de `to`) dos tempos em [from, to]; `null` se nenhum. */
function latestIn(times: Float32Array, from: number, to: number): number | null {
  let latest: number | null = null
  for (const t of times) if (t >= from && t <= to && (latest === null || t > latest)) latest = t
  return latest
}

/**
 * Os tempos fortes de um lado firme em [from, to], em ordem: as marcas do modelo na fase da janela; sem nenhuma
 * ali, os pontos da grade da janela na fase votada (o modelo às vezes deixa de marcar um tempo forte, ou o
 * marca fora da fase).
 */
function downbeatsIn(side: Firm, from: number, to: number): number[] {
  const marks = Array.from(phaseDownbeats(side.rhythm, side.metrics)).filter((t) => t >= from && t <= to)
  if (marks.length > 0) return marks
  const { grid, beatsPerBar } = side.beat
  const phase = side.metrics.barPhase ?? 0
  const points: number[] = []
  for (let n = Math.ceil((from - grid.origin) / grid.period); grid.origin + n * grid.period <= to; n++) {
    if ((((n - phase) % beatsPerBar) + beatsPerBar) % beatsPerBar === 0) points.push(grid.origin + n * grid.period)
  }
  return points
}

/**
 * Na batida, o tempo forte de saída D e a troca pelas janelas: o último tempo forte de A cuja saída (D menos a
 * anacruse de B, na velocidade da troca) não passa do ponto de hoje, para a troca começar no último compasso
 * antes dele; no pior caso, o D do corte (`cutD`). `null` sem um compasso inteiro: corte (`drift`).
 */
function beatExit(A: Firm, cutD: number, lead: number, ratio: number, frame: Frame, end: number): { downbeat: number; trade: BeatTrade } | null {
  const { todayPoint, followSeconds } = frame
  const bar = A.beat.barSeconds
  const candidates = [...downbeatsIn(A, todayPoint - bar, todayPoint + lead / Math.min(1, ratio)), cutD].sort((x, y) => y - x)
  for (const downbeat of candidates) {
    const trade = beatTrade(downbeat, lead, bar, ratio, followSeconds, end)
    if (trade && trade.exitAt <= todayPoint + ROUNDING_SLACK) return { downbeat, trade }
  }
  return null
}

/**
 * Pelas janelas: `beat` se os compassos casam e os andamentos diferem até 8%; senão `cut`. A conta usa a
 * oitava k de B que deixa `r = bpmA·k / bpmB` mais perto de 1: B a `r` toca a `bpmA·k`.
 */
function windowKind(beatA: FirmBeat, beatB: FirmBeat): WindowKind {
  const ratio = (k: number): number => (beatA.bpm * k) / beatB.bpm
  const k = OCTAVES.reduce((best, octave) => (Math.abs(ratio(octave) - 1) < Math.abs(ratio(best) - 1) ? octave : best))
  if (!BAR_RATIOS.includes(beatB.beatsPerBar / (k * beatA.beatsPerBar))) return { kind: 'cut', reason: 'meter' }
  if (Math.abs(ratio(k) - 1) > MAX_TEMPO_DIFF) return { kind: 'cut', reason: 'tempo' }
  return { kind: 'beat', octave: k, ratio: ratio(k) }
}

/**
 * Troca alinhada (`beat` ou `cut`), com B tocando do começo dela (`startBase`):
 * - o tempo forte de A no último compasso antes do ponto de hoje (o mais perto dele) precisa ter o trecho do
 *   corte firme; sem isso, não há troca alinhada (`clearA` falso). Ele é o D do corte;
 * - o primeiro tempo forte de B, d1, fica no começo dela (ao menos 4 tempos, com folga para a marca que erra
 *   uns ms) e cai em D; o trecho de B que soa na troca, e mais 8 tempos, precisa ser firme; sem isso, não há
 *   troca alinhada (`clearB` falso);
 * - sem a marca do modelo, vale o ponto da grade na fase votada; D e d1 são os pontos das grades locais.
 * Na batida, D é o último tempo forte cuja saída (D menos a anacruse de B) fica no último compasso antes do
 * ponto de hoje; compassos inteiros de A depois de D, e a velocidade pelos trechos (localAlign.ts). Com o
 * trecho de A na troca sem firmeza, não há troca alinhada (`clearA` falso). Senão, corte: as rampas acabam em
 * D, com B no tempo forte dela, na velocidade normal.
 */
function alignedPlan(a: TransitionSide, b: TransitionSide, A: Firm, B: Firm, frame: Frame): Aligned {
  const { todayPoint, endA, startBase, followSeconds } = frame
  const last = downbeatsIn(A, todayPoint - A.beat.barSeconds, todayPoint).at(-1) ?? null
  const cutGrid = last === null ? null : exitGrid(A.rhythm, last - CUT_SECONDS, CUT_SECONDS, A.beat.grid.period)
  const reach = Math.max(B.beat.barSeconds, ENTRY_BEATS * B.beat.grid.period)
  const first = downbeatsIn(B, startBase - ENTRY_SLACK, startBase + reach + ENTRY_SLACK)[0] ?? null
  if (last === null || cutGrid === null || first === null) return { clearA: cutGrid !== null, clearB: first !== null }
  const D = exitPoint(last, cutGrid, A.beat.beatsPerBar, todayPoint)
  // A troca na batida acaba antes do fim da região e do fim musical de A.
  const end = Math.min(a.regionEnd - END_MARGIN, endA)
  const window = windowKind(A.beat, B.beat)
  // Na batida pelas janelas: a anacruse de B antes de D e compassos inteiros de A depois; sem um, corte.
  const beat = window.kind === 'beat' ? beatExit(A, D, Math.max(0, first - startBase), window.ratio, frame, end) : null
  const gridB = entryGrid(B.rhythm, startBase, beat ? beat.trade.crossfade * beat.trade.rate : CUT_SECONDS, B.beat.grid.period)
  if (gridB === null) return { clearA: true, clearB: false }
  const entry = Math.max(startBase, snapToGrid(first, gridB))
  const common = { preroll: PREROLL_SECONDS, nextCueId: b.cueId }
  let reason: PlanReason = window.kind === 'cut' ? window.reason : 'drift'
  if (window.kind === 'beat' && beat) {
    const exit = { rhythm: A.rhythm, downbeat: beat.downbeat, beatsPerBar: A.beat.beatsPerBar, period: A.beat.grid.period, todayPoint, longest: followSeconds, end }
    const local = localAlign(exit, { lead: entry - startBase, period: gridB.period }, { ...beat.trade, octave: window.octave })
    if (local.kind === 'beat') {
      const { exitAt, crossfade, rate } = local
      return { plan: { kind: 'beat', exitAt, crossfade, startAt: startBase, rate, ...common }, reason: 'match' }
    }
    // O fim de A freia ou foge da grade: a troca suave do fim, e não um corte seco antes dele.
    if (local.kind === 'phrase') return { clearA: false, clearB: true }
    reason = local.reason
  }
  // Corte: as rampas acabam em D, com B inteira no tempo forte dela. B não começa antes do Trim In: presa nele,
  // a troca encurta (até o micro-fade) e ainda acaba em D.
  const startAt = Math.max(b.regionStart, entry - CUT_SECONDS)
  const crossfade = startAt > entry - CUT_SECONDS ? Math.max(MICRO_FADE, entry - startAt) : CUT_SECONDS
  return { plan: { kind: 'cut', exitAt: D - crossfade, crossfade, startAt, rate: 1, ...common }, reason }
}

/**
 * Confere as invariantes do plano (nunca depois do ponto de hoje, a próxima dura a troca também na
 * velocidade dela, velocidade positiva, sem NaN); fora delas, a emenda comum. O resumo conta quanto antes do
 * fim de A que se ouve (`endA`: o Trim Out ou o fim musical, sem a cauda em silêncio) a troca começa.
 * Exportada para os testes.
 */
export function finish(
  a: TransitionSide,
  b: TransitionSide,
  limits: { todayPoint: number; endA: number },
  plan: FollowPlan,
  reason: PlanReason,
  bpmA: number | null,
  bpmB: number | null,
): PlanResult {
  const { exitAt, crossfade, startAt, rate } = plan
  const valid =
    [exitAt, crossfade, startAt, rate].every((value) => Number.isFinite(value)) &&
    exitAt >= a.regionStart &&
    exitAt <= limits.todayPoint &&
    crossfade > 0 &&
    rate > 0 &&
    exitAt + crossfade <= a.regionEnd &&
    startAt >= b.regionStart &&
    startAt < b.regionEnd &&
    startAt + crossfade <= b.regionEnd &&
    startAt + crossfade * rate <= b.regionEnd
  if (!valid) return plain('short', bpmA, bpmB)
  return { plan, summary: { kind: plan.kind, reason, bpmA, bpmB, secondsBeforeEnd: limits.endA - exitAt, rate: plan.rate } }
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
  const frame: Frame = { todayPoint, endA, startBase, followSeconds }

  // O andamento é medido no trecho firme perto da troca (o fim de A, o começo de B), não na faixa toda.
  const metricsA = steadyWindow(analysisA.rhythm, todayPoint - EXIT_METRICS_SECONDS, endA, 'end').metrics
  const metricsB = steadyWindow(analysisB.rhythm, startBase, Math.min(startBase + ENTRY_METRICS_SECONDS, b.regionEnd), 'start').metrics
  const beatA = firmBeat(metricsA)
  const beatB = firmBeat(metricsB)
  // Lado com batida clara onde a troca precisa dela (o fim de A, o começo de B).
  let clearA = beatA !== null
  let clearB = beatB !== null
  if (aligned && beatA && beatB) {
    const firmA: Firm = { rhythm: analysisA.rhythm, metrics: metricsA, beat: beatA }
    const firmB: Firm = { rhythm: analysisB.rhythm, metrics: metricsB, beat: beatB }
    const result = alignedPlan(a, b, firmA, firmB, frame)
    if ('plan' in result) return finish(a, b, frame, result.plan, result.reason, beatA.bpm, beatB.bpm)
    // Sem tempo forte firme para sair ou para entrar: na frase, como se aquele lado não tivesse batida.
    clearA = result.clearA
    clearB = result.clearB
  }

  // Suave na frase, sem alinhar as batidas: numa pausa de A nos 2 s antes do ponto de hoje; sem ela, no tempo
  // forte de A (com batida) mais perto dele nesse trecho; senão, no próprio ponto de hoje.
  const from = todayPoint - PHRASE_EXIT_SECONDS
  const downbeat = beatA ? latestIn(phaseDownbeats(analysisA.rhythm, metricsA), from, todayPoint) : null
  const exitAt = pauseNear(analysisA.waveform, from, todayPoint, todayPoint) ?? downbeat ?? todayPoint
  const reason: PlanReason = clearA && clearB ? 'unaligned' : clearA ? 'no-beat-b' : clearB ? 'no-beat-a' : 'no-beat-both'
  const crossfade = Math.min(followSeconds, a.regionEnd - exitAt - END_MARGIN)
  const plan: FollowPlan = { kind: 'phrase', exitAt, crossfade, startAt: startBase, preroll: 0, rate: 1, nextCueId: b.cueId }
  return finish(a, b, frame, plan, reason, metricsA.bpm, metricsB.bpm)
}
