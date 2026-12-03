import type { AssetWaveform } from '../../domain/types'
import { WAVEFORM_FLOOR_DB, waveformByteToDb } from '../../domain/waveform'

// Desenho da forma de onda no canvas, em pixels do aparelho (testado em tests/waveform.test.ts).
//
// Escala de exibição: altura = ((dB + 60) / 60)², o byte guardado ao quadrado. Uma introdução a −40 dB
// ainda ocupa 11% da altura (−30 dB, 25%), enquanto numa faixa masterizada alta o corpo do RMS varia
// entre ~59% (−14 dB) e ~75% (−8 dB): dá para ver a estrutura da música em vez de um bloco chapado.
// Em amplitude linear a introdução sumiria; em dB puro, a faixa alta viraria um bloco no topo.

/** Altura (0–1) de cada byte da escala. */
const LEVEL = Float32Array.from({ length: 256 }, (_, byte) => (byte / 255) ** 2)
/** Potência (média dos quadrados) de cada byte, para juntar bins numa coluna pela média de energia. */
const POWER = Float64Array.from({ length: 256 }, (_, byte) => (byte === 0 ? 0 : 10 ** (waveformByteToDb(byte) / 10)))

/** Altura (0–1) de uma potência média. */
function levelOfPower(power: number): number {
  if (!(power > 0)) return 0
  const x = (10 * Math.log10(power) - WAVEFORM_FLOOR_DB) / -WAVEFORM_FLOOR_DB
  return x <= 0 ? 0 : x >= 1 ? 1 : x * x
}

export interface ColumnLevels {
  peak: Float32Array
  rms: Float32Array
}

/**
 * Altura do pico e do RMS em cada coluna (0–1): o maior pico e a média de energia dos bins que caem
 * na coluna. `duration` é a linha do tempo inteira; colunas além do áudio analisado ficam em 0.
 */
export function columnLevels(waveform: AssetWaveform, duration: number, columns: number): ColumnLevels {
  const peak = new Float32Array(Math.max(0, columns))
  const rms = new Float32Array(Math.max(0, columns))
  const bins = waveform.peak.length
  if (!(duration > 0) || !(waveform.duration > 0) || bins === 0) return { peak, rms }
  const binsPerSecond = bins / waveform.duration
  for (let x = 0; x < columns; x++) {
    const first = Math.floor((x / columns) * duration * binsPerSecond)
    if (first >= bins) break
    const last = Math.min(bins, Math.max(first + 1, Math.ceil(((x + 1) / columns) * duration * binsPerSecond)))
    let top = 0
    let power = 0
    for (let bin = first; bin < last; bin++) {
      const level = LEVEL[waveform.peak[bin]]
      if (level > top) top = level
      power += POWER[waveform.rms[bin]]
    }
    peak[x] = top
    rms[x] = Math.min(top, levelOfPower(power / (last - first)))
  }
  return { peak, rms }
}

/** Cores (tokens do tema): onda no trecho, onda fora dele, fundo do trecho e linhas da régua. */
export interface WaveformPalette {
  wave: string
  dim: string
  region: string
  grid: string
}

export interface WaveformScene {
  levels: ColumnLevels | null
  /** Linha do tempo (s). */
  duration: number
  /** Trecho que toca (s). */
  start: number
  end: number
  /** Intervalo da régua (s). */
  gridStep: number
}

/** Uma camada da onda: corpo do RMS, área do pico e o contorno dele. */
interface Layer {
  body: Path2D
  halo: Path2D
  edge: Path2D
}

const layer = (): Layer => ({ body: new Path2D(), halo: new Path2D(), edge: new Path2D() })

/** Pinta uma camada: no trecho, forte; fora dele, esmaecida. */
function paint(ctx: CanvasRenderingContext2D, shapes: Layer, color: string, strong: boolean): void {
  ctx.fillStyle = color
  ctx.globalAlpha = strong ? 0.35 : 0.3
  ctx.fill(shapes.halo)
  ctx.globalAlpha = strong ? 0.9 : 0.6
  ctx.fill(shapes.edge)
  ctx.globalAlpha = strong ? 1 : 0.85
  ctx.fill(shapes.body)
}

/** Desenha a cena inteira (só quando muda o tamanho, os dados ou o trecho; o cursor é outro elemento). */
export function drawWaveform(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scene: WaveformScene,
  palette: WaveformPalette,
): void {
  ctx.clearRect(0, 0, width, height)
  const { duration, levels } = scene
  if (!(duration > 0) || width <= 0 || height <= 0) return
  const xStart = Math.round((scene.start / duration) * width)
  const xEnd = Math.round((scene.end / duration) * width)

  ctx.fillStyle = palette.region
  ctx.globalAlpha = 0.09
  ctx.fillRect(xStart, 0, Math.max(1, xEnd - xStart), height)
  ctx.fillStyle = palette.grid
  ctx.globalAlpha = 1
  for (let k = 1; k * scene.gridStep < duration; k++) {
    ctx.fillRect(Math.round(((k * scene.gridStep) / duration) * width), 0, 1, height)
  }
  const mid = Math.floor(height / 2)
  ctx.fillRect(0, mid, width, 1)

  if (levels) {
    const half = Math.max(1, mid - 1)
    const inside = layer()
    const outside = layer()
    for (let x = 0; x < width && x < levels.peak.length; x++) {
      const top = levels.peak[x]
      if (top <= 0) continue
      const shapes = x >= xStart && x < xEnd ? inside : outside
      const peak = Math.max(1, Math.round(top * half))
      shapes.halo.rect(x, mid - peak, 1, 2 * peak + 1)
      shapes.edge.rect(x, mid - peak, 1, 1)
      shapes.edge.rect(x, mid + peak, 1, 1)
      const rms = Math.round(levels.rms[x] * half)
      if (rms > 0) shapes.body.rect(x, mid - rms, 1, 2 * rms + 1)
    }
    paint(ctx, outside, palette.dim, false)
    paint(ctx, inside, palette.wave, true)
  }
  ctx.globalAlpha = 1
}
