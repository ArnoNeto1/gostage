import type { AssetWaveform } from './types'

// Formato da forma de onda guardada com o áudio (funções puras, testadas em tests/waveform.test.ts).
// Sem outras dependências: entra também no worker da medição de volume.

/** Resolução: um bin a cada ~50 ms, de 400 (efeito curto) a 12 000 por áudio (≈ 24 KB no banco). */
export const WAVEFORM_BIN_SECONDS = 0.05
export const WAVEFORM_MIN_BINS = 400
export const WAVEFORM_MAX_BINS = 12_000
/** Piso da escala: byte 0 = −60 dBFS ou menos (ou silêncio); 255 = 0 dBFS (≈ 0,24 dB por passo). */
export const WAVEFORM_FLOOR_DB = -60
/** Maior duração aceita ao ler do banco (s): muito acima do que a medição chega a decodificar. */
const MAX_DURATION = 24 * 3600

/** Quantos bins tem a forma de onda de um áudio com esta duração (s). */
export function waveformBins(duration: number): number {
  const wanted = Number.isFinite(duration) && duration > 0 ? Math.round(duration / WAVEFORM_BIN_SECONDS) : 0
  return Math.min(WAVEFORM_MAX_BINS, Math.max(WAVEFORM_MIN_BINS, wanted))
}

/** dBFS → byte da escala (0–255). Abaixo do piso, NaN ou −∞ (silêncio) = 0; acima de 0 dBFS = 255. */
export function dbToWaveformByte(db: number): number {
  if (!(db > WAVEFORM_FLOOR_DB)) return 0
  return Math.min(255, Math.round(((db - WAVEFORM_FLOOR_DB) / -WAVEFORM_FLOOR_DB) * 255))
}

/** Byte da escala → dBFS (0 = o piso, −60). */
export const waveformByteToDb = (byte: number): number => WAVEFORM_FLOOR_DB + (byte / 255) * -WAVEFORM_FLOOR_DB

/** Nada acima de −60 dBFS no arquivo inteiro: arquivo em silêncio. */
export const isSilentWaveform = (waveform: AssetWaveform): boolean => waveform.peak.every((value) => value === 0)

/**
 * Forma de onda lida do banco (registro antigo ou dado estranho): tipos e tamanhos conferidos.
 * Qualquer coisa errada vira `null` ("não calculada") e a fila de medição calcula de novo.
 */
export function sanitizeWaveform(raw: unknown): AssetWaveform | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { duration, peak, rms } = raw as Record<string, unknown>
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION) return null
  if (!(peak instanceof Uint8Array) || !(rms instanceof Uint8Array)) return null
  if (peak.length !== rms.length || peak.length < WAVEFORM_MIN_BINS || peak.length > WAVEFORM_MAX_BINS) return null
  return { duration, peak, rms }
}
