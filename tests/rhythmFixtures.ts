import type { AnalyzedRhythm } from '../src/domain/rhythm'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import type { AssetWaveform } from '../src/domain/types'
import { WAVEFORM_BIN_SECONDS, dbToWaveformByte } from '../src/domain/waveform'

export interface GridRhythmOptions {
  bpm: number
  beatsPerBar: number
  from: number
  to: number
  /** Força de cada batida (0–255). Padrão 200. */
  strength?: number
  /** Arredonda os tempos a 20 ms, como o modelo marca as batidas. */
  quantize?: boolean
}

/** Ritmo regular: batidas de `from` a `to`, tempo forte a cada `beatsPerBar` batidas (o primeiro em `from`). */
export function gridRhythm({ bpm, beatsPerBar, from, to, strength = 200, quantize = false }: GridRhythmOptions): AnalyzedRhythm {
  const period = 60 / bpm
  const beats: number[] = []
  const downbeats: number[] = []
  for (let n = 0; from + n * period <= to + 1e-9; n++) {
    const raw = from + n * period
    const t = quantize ? Math.round(raw / 0.02) * 0.02 : raw
    beats.push(t)
    if (n % beatsPerBar === 0) downbeats.push(t)
  }
  return {
    status: 'analyzed',
    version: RHYTHM_VERSION,
    beats: Float32Array.from(beats),
    downbeats: Float32Array.from(downbeats),
    strength: new Uint8Array(beats.length).fill(strength),
  }
}

/** Trecho de nível constante: vale até `to` (s); o último se estende até o fim. */
export interface LevelSegment {
  to: number
  db: number
}

/** Forma de onda de bins de 50 ms; o RMS de cada bin vem do segmento que o contém (pico = RMS). */
export function waveformOf(duration: number, levels: LevelSegment[]): AssetWaveform {
  const bins = Math.max(1, Math.round(duration / WAVEFORM_BIN_SECONDS))
  const rms = new Uint8Array(bins)
  for (let i = 0; i < bins; i++) {
    const center = (i + 0.5) * (duration / bins)
    const segment = levels.find((s) => center < s.to) ?? levels[levels.length - 1]
    rms[i] = segment ? dbToWaveformByte(segment.db) : 0
  }
  return { duration, peak: rms.slice(), rms }
}
