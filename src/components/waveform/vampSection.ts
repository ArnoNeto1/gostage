import { musicStart } from '../../audio/transition/energy'
import { VAMP_EXACT_FROM } from '../../audio/vampTurn'
import type { AssetWaveform } from '../../domain/types'
import { MIN_VAMP } from '../../domain/validation'
import { toTenth, type KeyMove } from './geometry'

// Marcadores do Repetir trecho na forma de onda (funções puras, testadas em tests/vampSection.test.ts): o encaixe
// nos tempos fortes, os limites (dentro da região, com o trecho mínimo entre eles), o teclado, o trecho ao ligar
// (o guardado ou o padrão) e o aviso do trecho colado no começo do arquivo. Arrastado sem tempo forte por perto, o
// marcador fica no décimo de segundo (como as alças do corte); no tempo forte, no milissegundo dele (a volta cai na
// batida).

/** Encaixe: o marcador arrastado gruda no tempo forte mais perto a até isto (s). */
export const VAMP_SNAP = 0.3
/** Trecho padrão com as batidas: 4 compassos (4 tempos fortes). */
const DEFAULT_BARS = 4
/** Trecho padrão sem as batidas (s); a metade da região, se ela for curta. */
const DEFAULT_SECONDS = 8
/** Folga de ponto flutuante nas comparações (décimos não são exatos). */
const EPS = 1e-6

const VAMP_EDGE_WARNING = 'O trecho começa colado no início do arquivo: a volta pode tropeçar. Comece o trecho um pouco depois.'

export type VampMarker = 'start' | 'end'

/** O trecho que repete (s, no arquivo). */
export interface VampSection {
  vampStart: number
  vampEnd: number
}

/** A região tocada: do Trim In ao Trim Out, ou ao fim do arquivo (s); fim `Infinity` = duração desconhecida. */
export interface Span {
  start: number
  end: number
}

/** No milissegundo: tira o ruído do Float32 dos tempos fortes e das somas com décimos. */
const toMs = (seconds: number): number => Math.round(seconds * 1000) / 1000
/** O décimo de segundo de cima (o fim do trecho padrão nunca encurta o mínimo de 1 s). */
const ceilTenth = (seconds: number): number => Math.ceil(seconds * 10 - EPS) / 10

/** Dentro dos limites; se eles se cruzarem (trecho que já não cabe), vale o mínimo. */
const clampTo = (value: number, { min, max }: { min: number; max: number }): number => Math.max(min, Math.min(max, value))

/** O tempo forte mais perto de `seconds`, se estiver a até `VAMP_SNAP` (no milissegundo); senão `null`. */
function nearestDownbeat(seconds: number, downbeats: ArrayLike<number> | null): number | null {
  if (!downbeats || downbeats.length === 0) return null
  // Busca binária: o primeiro tempo forte em `seconds` ou depois; o mais perto é ele ou o anterior.
  let lo = 0
  let hi = downbeats.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (downbeats[mid] < seconds) lo = mid + 1
    else hi = mid
  }
  let best: number | null = null
  for (const i of [lo - 1, lo]) {
    if (i < 0 || i >= downbeats.length) continue
    if (best === null || Math.abs(downbeats[i] - seconds) < Math.abs(best - seconds)) best = downbeats[i]
  }
  return best !== null && Math.abs(best - seconds) <= VAMP_SNAP + EPS ? toMs(best) : null
}

/** Encaixe: o tempo forte mais perto, se estiver a até 0,3 s; senão (ou sem análise), `seconds` como veio. */
export function snapToDownbeat(seconds: number, downbeats: ArrayLike<number> | null): number {
  return nearestDownbeat(seconds, downbeats) ?? seconds
}

/** Até onde cada marcador vai: dentro da região, com o trecho mínimo (`MIN_VAMP`) até o outro. */
export function vampMarkerLimits(marker: VampMarker, section: VampSection, region: Span): { min: number; max: number } {
  return marker === 'start'
    ? { min: region.start, max: section.vampEnd - MIN_VAMP }
    : { min: section.vampStart + MIN_VAMP, max: region.end }
}

/** Marcador arrastado até `seconds`: no tempo forte, se houver um a até 0,3 s; senão no décimo. Preso aos limites. */
export function dragVampMarker(
  marker: VampMarker,
  seconds: number,
  section: VampSection,
  region: Span,
  downbeats: ArrayLike<number> | null,
): number {
  return clampTo(nearestDownbeat(seconds, downbeats) ?? toTenth(seconds), vampMarkerLimits(marker, section, region))
}

/**
 * Marcador depois de uma tecla: ±0,1 s ou ±1 s de onde ele está (sem encaixe: a tecla é o ajuste fino), ou o
 * mínimo/máximo dele. Com a duração desconhecida, End deixa o Fim onde está.
 */
export function nudgeVampMarker(marker: VampMarker, move: KeyMove, section: VampSection, region: Span): number {
  const limits = vampMarkerLimits(marker, section, region)
  const current = marker === 'start' ? section.vampStart : section.vampEnd
  if (move === 'max' && !Number.isFinite(limits.max)) return current
  const target = move === 'min' ? limits.min : move === 'max' ? limits.max : current + move
  return toMs(clampTo(target, limits))
}

/** Com as batidas: do primeiro tempo forte a partir do Trim In até 4 compassos depois, nos compassos que couberem. */
function sectionOnBeats(region: Span, downbeats: ArrayLike<number>): VampSection | null {
  let first = -1
  for (let i = 0; i < downbeats.length && first < 0; i++) if (downbeats[i] >= region.start - EPS) first = i
  if (first < 0) return null
  const vampStart = toMs(downbeats[first])
  let vampEnd = region.end
  for (let i = Math.min(first + DEFAULT_BARS, downbeats.length - 1); i > first; i--) {
    if (downbeats[i] <= region.end + EPS) {
      vampEnd = toMs(downbeats[i])
      break
    }
  }
  return Number.isFinite(vampEnd) && vampEnd - vampStart >= MIN_VAMP - EPS ? { vampStart, vampEnd } : null
}

/**
 * Sem as batidas: até 8 s depois do Trim In, ou até a metade da região se ela for curta (nunca menos que o mínimo).
 * Começa onde a música começa (com a forma de onda), nunca antes de `VAMP_EXACT_FROM`: ligar não cai no aviso do
 * começo colado. Música que começa tão tarde que o trecho ficaria com menos de 1 s: o fim vai a 1 s depois dela.
 */
function sectionBySeconds(region: Span, waveform: AssetWaveform | null): VampSection | null {
  const length = region.end - region.start
  if (!(length >= MIN_VAMP - EPS)) return null
  const music = waveform ? musicStart(waveform, region.start, region.end) : region.start
  const vampStart = Math.min(toMs(Math.max(region.start, music, VAMP_EXACT_FROM)), region.end - MIN_VAMP)
  const span = Math.max(MIN_VAMP, Math.min(DEFAULT_SECONDS, length / 2))
  const vampEnd = Math.min(region.end, ceilTenth(Math.max(region.start + span, vampStart + MIN_VAMP)))
  return vampEnd - vampStart >= MIN_VAMP - EPS ? { vampStart, vampEnd } : null
}

/**
 * Trecho ao ligar o Repetir trecho. Com as batidas: do primeiro tempo forte a partir do Trim In até 4 compassos
 * depois, sem passar da região (os compassos inteiros que couberem; nenhum, até o fim da região). Sem as batidas,
 * ou sem trecho que caiba a partir do tempo forte: até 8 s depois do Trim In, ou até a metade da região se ela for
 * curta, começando onde a música começa e não antes de 0,1 s. Região menor que o trecho mínimo: `null`.
 */
export function defaultVampSection(
  region: Span,
  downbeats: ArrayLike<number> | null,
  waveform: AssetWaveform | null = null,
): VampSection | null {
  return (downbeats && downbeats.length > 0 ? sectionOnBeats(region, downbeats) : null) ?? sectionBySeconds(region, waveform)
}

/**
 * Trecho ao ligar o Repetir trecho: o que a faixa já tem guardado, preso à região como o store faz, se ainda tiver
 * pelo menos 1 s (desligar e ligar de novo não perde o trecho marcado); senão o padrão. Trocar o áudio zera os
 * marcadores (no store): os de outro arquivo nunca voltam. `null` = não há trecho que caiba.
 */
export function enableVampSection(
  stored: VampSection,
  region: Span,
  downbeats: ArrayLike<number> | null,
  waveform: AssetWaveform | null = null,
): VampSection | null {
  const vampStart = Math.min(region.end, Math.max(region.start, stored.vampStart))
  const vampEnd = Math.min(region.end, Math.max(region.start, stored.vampEnd))
  if (vampEnd - vampStart >= MIN_VAMP - EPS) return { vampStart, vampEnd }
  return defaultVampSection(region, downbeats, waveform)
}

/** O aviso do trecho colado no começo do arquivo (a volta sai por busca, com um tropeço), ou `null`. */
export function vampEdgeWarning(vampStart: number): string | null {
  return vampStart < VAMP_EXACT_FROM - EPS ? VAMP_EDGE_WARNING : null
}
