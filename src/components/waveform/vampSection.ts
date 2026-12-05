import { VAMP_EXACT_FROM } from '../../audio/vampTurn'
import { MIN_VAMP } from '../../domain/validation'
import { toTenth, type KeyMove } from './geometry'

// Marcadores do Repetir trecho na forma de onda (funções puras, testadas em tests/vampSection.test.ts): o encaixe
// nos tempos fortes, os limites (dentro da região, com o trecho mínimo entre eles), o teclado, o trecho padrão ao
// ligar e o aviso do trecho colado no começo do arquivo. Arrastado sem tempo forte por perto, o marcador fica no
// décimo de segundo (como as alças do corte); no tempo forte, no milissegundo dele (a volta cai na batida).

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

/** Sem as batidas: do Trim In até 8 s depois, ou até a metade da região se ela for curta (nunca menos que o mínimo). */
function sectionBySeconds(region: Span): VampSection | null {
  const length = region.end - region.start
  if (!(length >= MIN_VAMP - EPS)) return null
  const span = Math.max(MIN_VAMP, Math.min(DEFAULT_SECONDS, length / 2))
  return { vampStart: region.start, vampEnd: toTenth(region.start + span) }
}

/**
 * Trecho ao ligar o Repetir trecho. Com as batidas: do primeiro tempo forte a partir do Trim In até 4 compassos
 * depois, sem passar da região (os compassos inteiros que couberem; nenhum, até o fim da região). Sem as batidas,
 * ou sem trecho que caiba a partir do tempo forte: do Trim In até 8 s depois, ou até a metade da região se ela for
 * curta. Região menor que o trecho mínimo: `null`.
 */
export function defaultVampSection(region: Span, downbeats: ArrayLike<number> | null): VampSection | null {
  return (downbeats && downbeats.length > 0 ? sectionOnBeats(region, downbeats) : null) ?? sectionBySeconds(region)
}

/** O aviso do trecho colado no começo do arquivo (a volta sai por busca, com um tropeço), ou `null`. */
export function vampEdgeWarning(vampStart: number): string | null {
  return vampStart < VAMP_EXACT_FROM - EPS ? VAMP_EDGE_WARNING : null
}
