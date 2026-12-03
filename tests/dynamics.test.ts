import { describe, expect, it } from 'vitest'
import { LIMITER } from '../src/audio/constants'
import { SAFETY_CEILING, SAFETY_KNEE, limiterMakeupDb, safetyClipCurve } from '../src/audio/dynamics'

/** Leitura da curva como o WaveShaperNode faz: entrada em [−1, 1] → índice, interpolação linear. */
function shape(curve: Float32Array, x: number): number {
  const clamped = Math.max(-1, Math.min(1, x))
  const pos = ((clamped + 1) / 2) * (curve.length - 1)
  const i = Math.floor(pos)
  const frac = pos - i
  return i >= curve.length - 1 ? curve[curve.length - 1] : curve[i] * (1 - frac) + curve[i + 1] * frac
}

describe('ganho de compensação do DynamicsCompressor', () => {
  it('com os parâmetros da spec (−1 dB, 20:1) o compressor soma ≈ +0,57 dB', () => {
    expect(limiterMakeupDb(LIMITER.threshold, LIMITER.ratio)).toBeCloseTo(0.57, 2)
  })

  it('threshold 0 dB não gera compensação', () => {
    expect(Math.abs(limiterMakeupDb(0, 20))).toBe(0)
  })
})

describe('clipper de segurança', () => {
  const curve = safetyClipCurve()

  it('é transparente abaixo do joelho', () => {
    for (const x of [0, 0.1, -0.25, 0.5, -0.9, SAFETY_KNEE - 0.001]) {
      expect(shape(curve, x)).toBeCloseTo(x, 3)
    }
  })

  it('nunca passa do teto, nem com sinal muito acima de 0 dBFS', () => {
    let max = 0
    for (const v of curve) max = Math.max(max, Math.abs(v))
    expect(max).toBeLessThan(SAFETY_CEILING)
    expect(Math.abs(shape(curve, 4))).toBeLessThan(SAFETY_CEILING)
    expect(Math.abs(shape(curve, -4))).toBeLessThan(SAFETY_CEILING)
  })

  it('é monotônica e simétrica (sem dobras que gerariam distorção estranha)', () => {
    for (let i = 1; i < curve.length; i++) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1])
    for (let i = 0; i < curve.length; i++) expect(curve[i]).toBeCloseTo(-curve[curve.length - 1 - i], 6)
  })
})
