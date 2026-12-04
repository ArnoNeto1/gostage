import type { AssetWaveform } from '../../domain/types'
import { WAVEFORM_FLOOR_DB, waveformByteToDb } from '../../domain/waveform'

// Medidas de energia sobre a forma de onda (RMS de cada bin em dB). Funções puras, sem NaN:
// forma de onda vazia ou janela fora do arquivo dão valores neutros.

/** Margem abaixo do nível típico que ainda conta como música. */
const MUSIC_MARGIN_DB = 30
/** Começo da música: só vale se estiver até este tempo (s) depois do início da região. */
const MAX_START_OFFSET = 10
/** Fim da música: nunca mais que isto (s) antes do fim da região. */
const MAX_END_TRIM = 20
const SMOOTH_SECONDS = 0.3
const MINIMUM_RADIUS = 0.5
const PAUSE_DEPTH_DB = 6
const PAUSE_TIE_DB = 1

function binSeconds(waveform: AssetWaveform): number {
  return waveform.rms.length > 0 && waveform.duration > 0 ? waveform.duration / waveform.rms.length : 0
}

/** Faixa de bins [first, last) cujo centro cai em [from, to). */
function binRange(waveform: AssetWaveform, from: number, to: number): [number, number] {
  const width = binSeconds(waveform)
  if (width === 0 || !(to > from)) return [0, 0]
  const first = Math.max(0, Math.ceil(from / width - 0.5))
  const last = Math.min(waveform.rms.length, Math.ceil(to / width - 0.5))
  return last > first ? [first, last] : [0, 0]
}

function dbAt(waveform: AssetWaveform, bin: number): number {
  return waveformByteToDb(waveform.rms[bin] ?? 0)
}

/** Nível típico (percentil 90 do RMS em dB) entre `from` e `to`; sem bins = −60. */
export function typicalLevelDb(waveform: AssetWaveform, from: number, to: number): number {
  const [first, last] = binRange(waveform, from, to)
  if (last <= first) return WAVEFORM_FLOOR_DB
  const values: number[] = []
  for (let i = first; i < last; i++) values.push(dbAt(waveform, i))
  values.sort((a, b) => a - b)
  return values[Math.min(values.length - 1, Math.floor(0.9 * values.length))] ?? WAVEFORM_FLOOR_DB
}

/** Quando a música começa na região (pula silêncio inicial curto; introdução baixa conta como música). */
export function musicStart(waveform: AssetWaveform, regionStart: number, regionEnd: number): number {
  const [first, last] = binRange(waveform, regionStart, regionEnd)
  if (last <= first) return regionStart
  const threshold = typicalLevelDb(waveform, regionStart, regionEnd) - MUSIC_MARGIN_DB
  const width = binSeconds(waveform)
  for (let i = first; i < last; i++) {
    if (dbAt(waveform, i) > threshold) {
      const start = Math.max(regionStart, i * width)
      return start > regionStart + MAX_START_OFFSET ? regionStart : start
    }
  }
  return regionStart
}

/** Quando a música acaba na região (corta cauda silenciosa, até 20 s). */
export function musicEnd(waveform: AssetWaveform, regionStart: number, regionEnd: number): number {
  const [first, last] = binRange(waveform, regionStart, regionEnd)
  if (last <= first) return regionEnd
  const threshold = typicalLevelDb(waveform, regionStart, regionEnd) - MUSIC_MARGIN_DB
  const width = binSeconds(waveform)
  for (let i = last - 1; i >= first; i--) {
    if (dbAt(waveform, i) > threshold) {
      const end = Math.min(regionEnd, (i + 1) * width)
      return Math.max(regionEnd - MAX_END_TRIM, end)
    }
  }
  return regionEnd
}

/** dB do bin com média móvel centrada de `radius` bins de cada lado. */
function smoothedDb(waveform: AssetWaveform, bin: number, radius: number): number {
  const lo = Math.max(0, bin - radius)
  const hi = Math.min(waveform.rms.length - 1, bin + radius)
  let sum = 0
  for (let i = lo; i <= hi; i++) sum += dbAt(waveform, i)
  return sum / (hi - lo + 1)
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/**
 * Pausa (queda funda de volume, como uma respiração entre frases) mais marcante entre `from` e `to`,
 * em segundos; empate de profundidade vai para a mais perto de `target`. Sem pausa = `null`.
 */
export function pauseNear(waveform: AssetWaveform, from: number, to: number, target: number): number | null {
  const [first, last] = binRange(waveform, from, to)
  const width = binSeconds(waveform)
  if (last <= first || width === 0) return null
  const smoothRadius = Math.max(0, Math.round(SMOOTH_SECONDS / width / 2))
  const minRadius = Math.max(1, Math.round(MINIMUM_RADIUS / width))
  const levels: number[] = []
  for (let i = first; i < last; i++) levels.push(smoothedDb(waveform, i, smoothRadius))
  const median = medianOf(levels)
  const candidates: { time: number; db: number }[] = []
  for (let k = 0; k < levels.length; k++) {
    const level = levels[k] ?? 0
    if (level > median - PAUSE_DEPTH_DB) continue
    let isMinimum = true
    for (let j = Math.max(0, k - minRadius); j <= Math.min(levels.length - 1, k + minRadius); j++) {
      const other = levels[j] ?? 0
      if (other < level || (other === level && j < k)) {
        isMinimum = false
        break
      }
    }
    if (isMinimum) candidates.push({ time: (first + k + 0.5) * width, db: level })
  }
  if (candidates.length === 0) return null
  const deepest = Math.min(...candidates.map((c) => c.db))
  let best: { time: number; db: number } | undefined
  for (const c of candidates) {
    if (c.db > deepest + PAUSE_TIE_DB) continue
    if (!best || Math.abs(c.time - target) < Math.abs(best.time - target)) best = c
  }
  return best ? best.time : null
}

function meanDb(waveform: AssetWaveform, from: number, to: number): number | null {
  const [first, last] = binRange(waveform, from, to)
  if (last <= first) return null
  let sum = 0
  for (let i = first; i < last; i++) sum += dbAt(waveform, i)
  return sum / (last - first)
}

/** Mudança de energia em `at`: média dos dB nos `span` s seguintes menos a dos `span` s anteriores. */
export function energyChangeDb(waveform: AssetWaveform, at: number, span: number): number {
  const after = meanDb(waveform, at, at + span)
  const before = meanDb(waveform, at - span, at)
  return after === null || before === null ? 0 : after - before
}
