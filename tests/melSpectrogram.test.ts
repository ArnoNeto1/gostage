import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fft } from '../src/audio/rhythm/fft'
import { logMelSpectrogram, spectrogramFrames } from '../src/audio/rhythm/melSpectrogram'

/** Sinal da fixture, gerado igual ao do código oficial (float64, depois float32). */
function sinalDaFixture(): Float32Array {
  const n = 11025
  const x = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / 22050
    x[i] = 0.5 * Math.sin(2 * Math.PI * 440 * t) + 0.25 * Math.sin(2 * Math.PI * 3000 * t)
  }
  x[5000] += 0.9
  return Float32Array.from(x)
}

describe('espectrograma', () => {
  it('bate com o código oficial', async () => {
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/beat-this/espectrograma.json', import.meta.url), 'utf8'),
    ) as { frames: number; bins: number; valores: number[] }
    const saida = await logMelSpectrogram(sinalDaFixture())
    expect(fixture.frames).toBe(26)
    expect(saida.length).toBe(fixture.frames * fixture.bins)
    let maior = 0
    for (let i = 0; i < saida.length; i++) {
      maior = Math.max(maior, Math.abs(saida[i]! - fixture.valores[i]!))
    }
    expect(maior).toBeLessThanOrEqual(1e-3)
  })

  it('conta de quadros', () => {
    expect(spectrogramFrames(11025)).toBe(26)
    expect(spectrogramFrames(441)).toBe(2)
  })

  it('silêncio dá zero', async () => {
    const saida = await logMelSpectrogram(new Float32Array(22050))
    expect(saida.length).toBe(spectrogramFrames(22050) * 128)
    expect(saida.every((v) => v === 0)).toBe(true)
  })

  it('FFT confere com a DFT direta', () => {
    const n = 64
    const re = new Float64Array(n)
    const im = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      re[i] = Math.random() * 2 - 1
      im[i] = Math.random() * 2 - 1
    }
    const entradaRe = Float64Array.from(re)
    const entradaIm = Float64Array.from(im)
    fft(re, im)
    for (let k = 0; k < n; k++) {
      let sr = 0
      let si = 0
      for (let j = 0; j < n; j++) {
        const a = (-2 * Math.PI * k * j) / n
        sr += entradaRe[j]! * Math.cos(a) - entradaIm[j]! * Math.sin(a)
        si += entradaRe[j]! * Math.sin(a) + entradaIm[j]! * Math.cos(a)
      }
      expect(Math.abs(re[k]! - sr)).toBeLessThanOrEqual(1e-9)
      expect(Math.abs(im[k]! - si)).toBeLessThanOrEqual(1e-9)
    }
  })

  it('para quando o sinal aborta', async () => {
    const controle = new AbortController()
    const motivo = new Error('cancelado')
    controle.abort(motivo)
    await expect(logMelSpectrogram(new Float32Array(22050), controle.signal)).rejects.toBe(motivo)
  })
})
