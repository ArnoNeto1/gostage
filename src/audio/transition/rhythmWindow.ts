import type { AnalyzedRhythm } from '../../domain/rhythm'

// Medidas de andamento e compasso de um trecho de uma faixa. O modelo marca batidas em quadros de
// 20 ms (122 bpm vira 125 na mediana, cada batida erra até ±10 ms), então o andamento e as posições
// vêm de uma reta ajustada por mínimos quadrados sobre todas as batidas do trecho.

export interface BeatGrid {
  /** Batida n da grade em `origin + n·period` (s). */
  origin: number
  period: number
}

export interface WindowMetrics {
  bpm: number | null
  beatsPerBar: 2 | 3 | 4 | null
  barSeconds: number | null
  grid: BeatGrid | null
  /** `beat` = andamento e compasso firmes; `pulse` = só pulso regular; `none` = sem ritmo confiável. */
  confidence: 'beat' | 'pulse' | 'none'
  /** Índice (mod `beatsPerBar`) da batida da grade que é tempo forte; `null` sem compasso. */
  barPhase: number | null
  /** Começo do trecho em que as batidas seguem a grade (s); `null` sem grade. */
  steadyFrom: number | null
  /** Fim desse trecho (s); `null` sem grade. */
  steadyTo: number | null
}

/** Uma janela de medida: as métricas e a janela (s) de onde elas vieram. */
export interface SteadyWindow {
  metrics: WindowMetrics
  from: number
  to: number
}

/** Medida de um trecho curto (o da troca): a grade só das batidas dele e o quanto elas fogem dela. */
export interface LocalGrid {
  grid: BeatGrid
  /** A maior distância (s) de uma batida do trecho até a grade. */
  maxResidual: number
  /** A distância (s) de cada batida do trecho (sem as espúrias) até a grade, em ordem de tempo. */
  residuals: number[]
  /** O maior intervalo entre duas batidas seguidas do trecho, em períodos da grade (2 = uma batida pulada). */
  maxGapBeats: number
  /** Batidas do trecho, sem as espúrias. */
  count: number
}

const MIN_BEATS = 8
/** A grade de um trecho curto pede ao menos isto de batidas. */
const MIN_LOCAL_BEATS = 6
const INTERVAL_TOLERANCE = 0.08
/**
 * No voto do período, o candidato precisa de ao menos esta fração dos intervalos perto dele (n1): sem
 * isso, uma batida extra no meio de dois tempos daria a metade do período (todo intervalo vale 2×).
 */
const MIN_VOTE_SHARE = 0.25
const MIN_REGULAR_SHARE = 0.8
const MIN_STRENGTH = 153
const MIN_BPM = 50
const MAX_BPM = 220
const MIN_DOWNBEATS = 3
const MIN_BAR_SHARE = 0.6
/** Batida a mais que isto (s) da grade está fora dela. */
const GRID_OUTLIER = 0.05
const EPSILON = 1e-9
/** Sub-janelas do trecho firme: tamanho e passo (s). */
const SUB_WINDOW = 14
const SUB_STEP = 2

const NONE: WindowMetrics = {
  bpm: null,
  beatsPerBar: null,
  barSeconds: null,
  grid: null,
  confidence: 'none',
  barPhase: null,
  steadyFrom: null,
  steadyTo: null,
}

/** A batida da grade mais perto de `t`. */
export function snapToGrid(t: number, grid: BeatGrid): number {
  return grid.origin + Math.round((t - grid.origin) / grid.period) * grid.period
}

/** A mediana (com um número par de valores, a média dos dois do meio); 0 sem valores. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** As batidas do modelo em [from, to] e a força de cada uma. */
function beatsIn(rhythm: AnalyzedRhythm, from: number, to: number): { beats: number[]; strengths: number[] } {
  const beats: number[] = []
  const strengths: number[] = []
  for (let i = 0; i < rhythm.beats.length; i++) {
    const t = rhythm.beats[i] ?? 0
    if (t >= from && t <= to) {
      beats.push(t)
      strengths.push(rhythm.strength[i] ?? 0)
    }
  }
  return { beats, strengths }
}

/** Os intervalos entre batidas seguidas. */
function intervalsOf(times: number[]): number[] {
  const intervals: number[] = []
  for (let k = 1; k < times.length; k++) intervals.push((times[k] ?? 0) - (times[k - 1] ?? 0))
  return intervals
}

/**
 * Período por voto: cada intervalo c recebe os intervalos a ±8% de c (n1) e a ±8% de 2c (n2); entre os
 * candidatos com n1 de ao menos 25% dos intervalos, vence o maior n1 + n2 (empate: o maior n1; depois, o
 * que aparece primeiro) e o período é a média dos intervalos a ±8% de c; sem candidato, 0. Ao contrário da
 * mediana, não cai entre dois valores quando a batida pulada passa da metade dos intervalos. A conta corre
 * pelos valores distintos (o modelo marca em quadros de 20 ms, então eles se repetem muito): O(n·k), e não
 * O(n²), com o mesmo resultado. Exportada para os testes.
 */
export function votePeriod(intervals: number[]): number {
  // Quantas vezes cada valor aparece, na ordem da primeira ocorrência (a do desempate).
  const counts = new Map<number, number>()
  for (const d of intervals) counts.set(d, (counts.get(d) ?? 0) + 1)
  const minN1 = MIN_VOTE_SHARE * intervals.length
  let best: { c: number; n1: number; score: number } | null = null
  for (const c of counts.keys()) {
    let n1 = 0
    let n2 = 0
    for (const [d, count] of counts) {
      if (Math.abs(d - c) <= INTERVAL_TOLERANCE * c) n1 += count
      else if (Math.abs(d - 2 * c) <= INTERVAL_TOLERANCE * 2 * c) n2 += count
    }
    const score = n1 + n2
    if (n1 < minN1) continue
    if (!best || score > best.score || (score === best.score && n1 > best.n1)) best = { c, n1, score }
  }
  if (!best) return 0
  const c = best.c
  const close = intervals.filter((d) => Math.abs(d - c) <= INTERVAL_TOLERANCE * c)
  return close.reduce((a, b) => a + b, 0) / close.length
}

/**
 * Reta t = origin + período·índice por mínimos quadrados; `null` se degenerada. O índice de cada batida
 * soma os intervalos, um a um, divididos pelo período de referência `p0` (a média dos intervalos perto do
 * período votado) e arredondados; uma batida pulada soma 2. Contado de ponta a ponta, `(t − t0) / p0`
 * acumularia o erro de `p0` e deixaria o índice derivar.
 */
function fitGrid(times: number[], p0: number): BeatGrid | null {
  const n = times.length
  const indexes: number[] = [0]
  for (let k = 1; k < n; k++) {
    const step = Math.max(1, Math.round(((times[k] ?? 0) - (times[k - 1] ?? 0)) / p0))
    indexes.push((indexes[k - 1] ?? 0) + step)
  }
  let sumI = 0
  let sumT = 0
  for (let k = 0; k < n; k++) {
    sumI += indexes[k] ?? 0
    sumT += times[k] ?? 0
  }
  const meanI = sumI / n
  const meanT = sumT / n
  let num = 0
  let den = 0
  for (let k = 0; k < n; k++) {
    const di = (indexes[k] ?? 0) - meanI
    num += di * ((times[k] ?? 0) - meanT)
    den += di * di
  }
  if (den === 0) return null
  const period = num / den
  if (!Number.isFinite(period) || period <= 0) return null
  return { origin: meanT - period * meanI, period }
}

/**
 * Tira batidas espúrias coladas (o modelo às vezes marca uma a ~80 ms de uma verdadeira): enquanto dois
 * vizinhos ficarem a menos de metade do intervalo típico `m0`, cai o mais longe da previsão
 * (anterior mantida + m0); sem anterior, cai o de menor força (empate: o primeiro).
 */
function dropSpurious(times: number[], strengths: number[], m0: number): { beats: number[]; strengths: number[] } {
  const beats: number[] = []
  const kept: number[] = []
  for (let k = 0; k < times.length; k++) {
    const t = times[k] ?? 0
    const w = strengths[k] ?? 0
    const last = beats[beats.length - 1]
    if (last === undefined || t - last >= 0.5 * m0) {
      beats.push(t)
      kept.push(w)
      continue
    }
    const before = beats[beats.length - 2]
    const dropLast =
      before !== undefined
        ? Math.abs(last - (before + m0)) > Math.abs(t - (before + m0))
        : (kept[kept.length - 1] ?? 0) <= w
    if (dropLast) {
      beats[beats.length - 1] = t
      kept[kept.length - 1] = w
    }
  }
  return { beats, strengths: kept }
}

/**
 * Limites do trecho firme: a janela toda, a não ser que depois da última dupla de batidas seguidas sobre a
 * grade (a até 50 ms dela) venham 2 ou mais batidas fora dela; aí o trecho acaba nessa dupla. O começo é
 * igual, pela primeira dupla. Uma batida só não basta: um final mais lento volta a cair na grade por acaso
 * a cada poucos tempos.
 */
function steadyEdges(beats: number[], grid: BeatGrid, from: number, to: number): { from: number; to: number } {
  const on = beats.map((t) => Math.abs(t - snapToGrid(t, grid)) <= GRID_OUTLIER)
  const offCount = (part: boolean[]): number => part.filter((x) => !x).length
  const n = beats.length
  // Índice da segunda batida da última dupla (−1 sem dupla) e da primeira batida da primeira dupla (n sem dupla).
  let last = n - 1
  while (last >= 1 && !(on[last] && on[last - 1])) last--
  if (last < 1) last = -1
  let first = 0
  while (first + 1 < n && !(on[first] && on[first + 1])) first++
  if (first + 1 >= n) first = n
  return {
    from: offCount(on.slice(0, first)) >= 2 ? (beats[first] ?? to) : from,
    to: offCount(on.slice(last + 1)) >= 2 ? (beats[last] ?? from) : to,
  }
}

/** Andamento, compasso e grade de batidas do trecho [from, to] da faixa. */
export function windowMetrics(rhythm: AnalyzedRhythm, from: number, to: number): WindowMetrics {
  const raw = beatsIn(rhythm, from, to)
  if (raw.beats.length < MIN_BEATS) return NONE
  // Período para a poda: o voto nos intervalos crus (a mediana cairia entre 0,43 e 0,86 s se o modelo
  // pulasse uma batida em mais da metade dos intervalos).
  const m0 = votePeriod(intervalsOf(raw.beats))
  if (!(m0 > 0)) return NONE
  const { beats, strengths } = dropSpurious(raw.beats, raw.strengths, m0)
  if (beats.length < MIN_BEATS) return NONE
  const intervals = intervalsOf(beats)
  const m = votePeriod(intervals)
  if (!(m > 0)) return NONE
  // Regular: a ±8% de 1× o período, ou de 2× (uma batida pulada).
  const near = (d: number, k: number): boolean => Math.abs(d - k * m) <= INTERVAL_TOLERANCE * k * m
  const regularIntervals = intervals.filter((d) => near(d, 1))
  const regularCount = intervals.filter((d) => near(d, 1) || near(d, 2)).length
  if (regularIntervals.length === 0 || regularCount / intervals.length < MIN_REGULAR_SHARE) return NONE
  if (median(strengths) < MIN_STRENGTH) return NONE
  const p0 = regularIntervals.reduce((a, b) => a + b, 0) / regularIntervals.length
  const firstGrid = fitGrid(beats, p0)
  if (!firstGrid) return NONE
  // Grade robusta: as batidas a mais de 50 ms da primeira reta saem e a reta é refeita, uma vez. A reta
  // refeita é a que vale; ela precisa ter 80% das batidas da janela a até 50 ms (a primeira reta é
  // puxada por poucas batidas fora de lugar, como as de uma introdução com pausa).
  const farFrom = (g: BeatGrid) => (t: number): boolean => Math.abs(t - snapToGrid(t, g)) > GRID_OUTLIER
  const grid = fitGrid(beats.filter((t) => !farFrom(firstGrid)(t)), p0)
  if (!grid) return NONE
  if (beats.filter((t) => !farFrom(grid)(t)).length < MIN_REGULAR_SHARE * beats.length) return NONE
  const bpm = 60 / grid.period
  if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) return NONE
  const { from: steadyFrom, to: steadyTo } = steadyEdges(beats, grid, from, to)

  const pulse: WindowMetrics = { bpm, beatsPerBar: null, barSeconds: null, grid, confidence: 'pulse', barPhase: null, steadyFrom, steadyTo }
  const downs: number[] = []
  for (const t of rhythm.downbeats) if (t >= from && t <= to) downs.push(t)
  if (downs.length < MIN_DOWNBEATS) return pulse
  const bar = chooseBar(downs, grid)
  if (!bar) return pulse
  return {
    bpm,
    beatsPerBar: bar.beatsPerBar,
    barSeconds: bar.beatsPerBar * grid.period,
    grid,
    confidence: 'beat',
    barPhase: bar.phase,
    steadyFrom,
    steadyTo,
  }
}

/** Índice (da grade) do tempo `t`, módulo `n`, sempre em 0..n-1. */
function gridPhase(t: number, grid: BeatGrid, n: number): number {
  const index = Math.round((t - grid.origin) / grid.period)
  return ((index % n) + n) % n
}

/**
 * Compasso por voto de fase: para cada tamanho (4, 3, 2) os tempos fortes votam no índice da grade
 * mod tamanho; vale a fase mais votada. 4 se tiver ≥ 60% (concordar mod 4 implica concordar mod 2,
 * então o 2 não pode ganhar só por ter share maior); 3 se ≥ 60% e mais que o 4; senão 2 se ≥ 60%.
 */
function chooseBar(downs: number[], grid: BeatGrid): { beatsPerBar: 2 | 3 | 4; phase: number } | null {
  const vote = (n: 2 | 3 | 4): { share: number; phase: number } => {
    const counts = Array.from({ length: n }, () => 0)
    for (const t of downs) counts[gridPhase(t, grid, n)]! += 1
    let phase = 0
    for (let k = 1; k < n; k++) if ((counts[k] ?? 0) > (counts[phase] ?? 0)) phase = k
    return { share: (counts[phase] ?? 0) / downs.length, phase }
  }
  const four = vote(4)
  if (four.share >= MIN_BAR_SHARE) return { beatsPerBar: 4, phase: four.phase }
  const three = vote(3)
  if (three.share >= MIN_BAR_SHARE && three.share > four.share) return { beatsPerBar: 3, phase: three.phase }
  const two = vote(2)
  if (two.share >= MIN_BAR_SHARE) return { beatsPerBar: 2, phase: two.phase }
  return null
}

/** Os tempos fortes do modelo que caem na fase votada da grade; sem compasso, os do modelo. */
export function phaseDownbeats(rhythm: AnalyzedRhythm, metrics: WindowMetrics): Float32Array {
  const { grid, beatsPerBar, barPhase } = metrics
  if (!grid || beatsPerBar === null || barPhase === null) return rhythm.downbeats
  return rhythm.downbeats.filter((t) => gridPhase(t, grid, beatsPerBar) === barPhase)
}

/**
 * As métricas da janela toda se ela der `beat`; senão, da primeira sub-janela de 14 s com `beat`, andando
 * 2 s a partir do lado `side` (`end`: do fim para trás; `start`: do começo para a frente), sem sair de
 * [from, to]. Sem nenhuma, as métricas da janela toda.
 */
export function steadyWindow(rhythm: AnalyzedRhythm, from: number, to: number, side: 'start' | 'end'): SteadyWindow {
  const whole = windowMetrics(rhythm, from, to)
  if (whole.confidence === 'beat') return { metrics: whole, from, to }
  for (let k = 0; ; k++) {
    const start = side === 'end' ? to - SUB_WINDOW - k * SUB_STEP : from + k * SUB_STEP
    const end = start + SUB_WINDOW
    if (start < from - EPSILON || end > to + EPSILON) break
    const metrics = windowMetrics(rhythm, start, end)
    if (metrics.confidence === 'beat') return { metrics, from: start, to: end }
  }
  return { metrics: whole, from, to }
}

/** Grade só das batidas de [from, to] (poda de espúrias, período por voto, fitGrid); null com menos de 6 batidas. */
export function localGrid(rhythm: AnalyzedRhythm, from: number, to: number): LocalGrid | null {
  const raw = beatsIn(rhythm, from, to)
  if (raw.beats.length < MIN_LOCAL_BEATS) return null
  const m0 = votePeriod(intervalsOf(raw.beats))
  if (!(m0 > 0)) return null
  const { beats } = dropSpurious(raw.beats, raw.strengths, m0)
  if (beats.length < MIN_LOCAL_BEATS) return null
  const intervals = intervalsOf(beats)
  const period = votePeriod(intervals)
  if (!(period > 0)) return null
  const grid = fitGrid(beats, period)
  if (!grid) return null
  const residuals = beats.map((t) => Math.abs(t - snapToGrid(t, grid)))
  let maxResidual = 0
  for (const residual of residuals) maxResidual = Math.max(maxResidual, residual)
  let maxGap = 0
  for (const d of intervals) maxGap = Math.max(maxGap, d)
  return { grid, maxResidual, residuals, maxGapBeats: maxGap / grid.period, count: beats.length }
}

/** A primeira batida de [from, to] (sem as espúrias) a mais de `tolerance` s da grade; `null` se nenhuma. */
export function firstOffGrid(rhythm: AnalyzedRhythm, grid: BeatGrid, from: number, to: number, tolerance: number): number | null {
  const raw = beatsIn(rhythm, from, to)
  const { beats } = dropSpurious(raw.beats, raw.strengths, grid.period)
  return beats.find((t) => Math.abs(t - snapToGrid(t, grid)) > tolerance) ?? null
}
