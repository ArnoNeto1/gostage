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
}

const MIN_BEATS = 8
const INTERVAL_TOLERANCE = 0.08
const MIN_REGULAR_SHARE = 0.8
const MIN_STRENGTH = 153
const MIN_BPM = 50
const MAX_BPM = 220
const MIN_DOWNBEATS = 3
const MIN_BAR_SHARE = 0.6
const SHORT_INTERVAL_FACTOR = 1.25

const NONE: WindowMetrics = { bpm: null, beatsPerBar: null, barSeconds: null, grid: null, confidence: 'none', barPhase: null }

/** A batida da grade mais perto de `t`. */
export function snapToGrid(t: number, grid: BeatGrid): number {
  return grid.origin + Math.round((t - grid.origin) / grid.period) * grid.period
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/**
 * Reta t = origin + período·índice por mínimos quadrados; `null` se degenerada. O índice de cada batida
 * soma os intervalos já divididos pelo período médio dos intervalos regulares (`p0`): a mediana `m` vem
 * quantizada em 20 ms e, usada direto de ponta a ponta, deixaria o índice derivar.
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

/** Andamento, compasso e grade de batidas do trecho [from, to] da faixa. */
export function windowMetrics(rhythm: AnalyzedRhythm, from: number, to: number): WindowMetrics {
  const rawBeats: number[] = []
  const rawStrengths: number[] = []
  for (let i = 0; i < rhythm.beats.length; i++) {
    const t = rhythm.beats[i] ?? 0
    if (t >= from && t <= to) {
      rawBeats.push(t)
      rawStrengths.push(rhythm.strength[i] ?? 0)
    }
  }
  if (rawBeats.length < MIN_BEATS) return NONE
  const rawIntervals: number[] = []
  for (let k = 1; k < rawBeats.length; k++) rawIntervals.push((rawBeats[k] ?? 0) - (rawBeats[k - 1] ?? 0))
  // Intervalo típico para a poda: a mediana da metade mais longa (batida extra só encurta intervalos;
  // com extras frequentes a mediana comum cairia entre o regular e o encurtado).
  const medianRaw = median(rawIntervals)
  const m0 = median(rawIntervals.filter((d) => d >= medianRaw))
  if (!(m0 > 0)) return NONE
  const { beats, strengths } = dropSpurious(rawBeats, rawStrengths, m0)
  if (beats.length < MIN_BEATS) return NONE
  const intervals: number[] = []
  for (let k = 1; k < beats.length; k++) intervals.push((beats[k] ?? 0) - (beats[k - 1] ?? 0))
  // Período: mediana dos intervalos curtos (a batida pulada só alonga; a mediana bruta pode cair no meio).
  const medianAll = median(intervals)
  const m = median(intervals.filter((d) => d <= SHORT_INTERVAL_FACTOR * medianAll))
  if (!(m > 0)) return NONE
  // Regular: a ±8% de 1× o período, ou de 2× (uma batida pulada).
  const near = (d: number, k: number): boolean => Math.abs(d - k * m) <= INTERVAL_TOLERANCE * k * m
  const regularIntervals = intervals.filter((d) => near(d, 1))
  const regularCount = intervals.filter((d) => near(d, 1) || near(d, 2)).length
  if (regularIntervals.length === 0 || regularCount / intervals.length < MIN_REGULAR_SHARE) return NONE
  if (median(strengths) < MIN_STRENGTH) return NONE
  const p0 = regularIntervals.reduce((a, b) => a + b, 0) / regularIntervals.length
  const grid = fitGrid(beats, p0)
  if (!grid) return NONE
  const bpm = 60 / grid.period
  if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) return NONE

  const pulse: WindowMetrics = { bpm, beatsPerBar: null, barSeconds: null, grid, confidence: 'pulse', barPhase: null }
  const downs: number[] = []
  for (const t of rhythm.downbeats) if (t >= from && t <= to) downs.push(t)
  if (downs.length < MIN_DOWNBEATS) return pulse
  const bar = chooseBar(downs, grid)
  if (!bar) return pulse
  return { bpm, beatsPerBar: bar.beatsPerBar, barSeconds: bar.beatsPerBar * grid.period, grid, confidence: 'beat', barPhase: bar.phase }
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
