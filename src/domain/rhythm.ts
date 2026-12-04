import type { AssetRhythm } from './types'

// Formato do ritmo guardado com o áudio (funções puras, testadas em tests/rhythmData.test.ts).
// Sem outras dependências: entra também no worker da análise de ritmo.

/** Muda quando o jeito de analisar muda: ritmo de outra versão é descartado e calculado de novo. */
export const RHYTHM_VERSION = 1
/** Máximo de batidas por áudio aceito ao ler do banco (≈ 100 min a 120 bpm). */
export const MAX_RHYTHM_BEATS = 12_000

export type AnalyzedRhythm = Extract<AssetRhythm, { status: 'analyzed' }>

/** Tempos finitos, não negativos e em ordem crescente. */
function isAscendingTimes(times: Float32Array): boolean {
  let previous = 0
  for (const time of times) {
    if (!Number.isFinite(time) || time < previous) return false
    previous = time
  }
  return true
}

/**
 * Ritmo lido do banco (registro antigo ou dado estranho): tipos, tamanhos e ordem conferidos.
 * Qualquer coisa errada vira `null` ("não analisado") e a fila de ritmo analisa de novo.
 */
export function sanitizeRhythm(raw: unknown): AssetRhythm | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { status, version, beats, downbeats, strength } = raw as Record<string, unknown>
  if (version !== RHYTHM_VERSION) return null
  if (status === 'skipped' || status === 'failed') return { status, version }
  if (status !== 'analyzed') return null
  if (!(beats instanceof Float32Array) || !(downbeats instanceof Float32Array) || !(strength instanceof Uint8Array)) return null
  if (beats.length > MAX_RHYTHM_BEATS || downbeats.length > MAX_RHYTHM_BEATS) return null
  if (strength.length !== beats.length) return null
  if (!isAscendingTimes(beats) || !isAscendingTimes(downbeats)) return null
  return { status, version, beats, downbeats, strength }
}
