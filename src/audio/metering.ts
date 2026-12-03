export interface LevelReading {
  rms: number
  peak: number
}

/** RMS e pico (lineares) de um bloco de amostras. Escreve em `out` para não alocar a cada frame. */
export function computeLevels(samples: Float32Array, out: LevelReading = { rms: 0, peak: 0 }): LevelReading {
  let sum = 0
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    sum += s * s
    const a = s < 0 ? -s : s
    if (a > peak) peak = a
  }
  out.rms = samples.length > 0 ? Math.sqrt(sum / samples.length) : 0
  out.peak = peak
  return out
}

/** Piso das conversões para dB (silêncio absoluto). */
export const DB_FLOOR = -90

export function linToDb(linear: number): number {
  return linear > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(linear)) : DB_FLOOR
}

export function dbToLin(db: number): number {
  return Math.pow(10, db / 20)
}

/**
 * Balística de medidor: sobe na hora (não esconde transientes) e desce no máximo
 * `releaseDbPerSec` (leitura estável, sem tremer).
 */
export function meterBallistics(shownDb: number, targetDb: number, dtSeconds: number, releaseDbPerSec: number): number {
  if (targetDb >= shownDb) return targetDb
  return Math.max(targetDb, shownDb - releaseDbPerSec * Math.max(0, dtSeconds))
}

/** Posição 0–1 num medidor com escala de `floorDb` até 0 dBFS. */
export function meterPosition(db: number, floorDb = -60): number {
  if (db <= floorDb) return 0
  if (db >= 0) return 1
  return (db - floorDb) / -floorDb
}
