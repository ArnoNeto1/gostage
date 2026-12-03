import { describe, expect, it } from 'vitest'
import { DB_FLOOR, computeLevels, dbToLin, linToDb, meterBallistics, meterPosition } from '../src/audio/metering'

describe('balística do medidor', () => {
  it('sobe na hora (não esconde transientes)', () => {
    expect(meterBallistics(-40, -6, 0.016, 20)).toBe(-6)
  })

  it('desce no máximo na velocidade de release', () => {
    expect(meterBallistics(-6, -60, 0.5, 20)).toBeCloseTo(-16)
    expect(meterBallistics(-6, -8, 0.5, 20)).toBe(-8)
  })

  it('dt negativo ou zero não mexe', () => {
    expect(meterBallistics(-6, -60, 0, 20)).toBe(-6)
    expect(meterBallistics(-6, -60, -1, 20)).toBe(-6)
  })
})

describe('computeLevels', () => {
  it('seno de amplitude 1 → RMS ≈ 0,707 e pico ≈ 1', () => {
    const rate = 48000
    const samples = new Float32Array(rate)
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin((2 * Math.PI * 1000 * i) / rate)
    const levels = computeLevels(samples)
    expect(levels.rms).toBeCloseTo(Math.SQRT1_2, 3)
    expect(levels.peak).toBeCloseTo(1, 3)
  })

  it('silêncio e bloco vazio → zeros', () => {
    expect(computeLevels(new Float32Array(1024))).toEqual({ rms: 0, peak: 0 })
    expect(computeLevels(new Float32Array(0))).toEqual({ rms: 0, peak: 0 })
  })

  it('pico usa valor absoluto (semiciclo negativo conta)', () => {
    expect(computeLevels(new Float32Array([0.2, -0.9, 0.5])).peak).toBeCloseTo(0.9)
  })

  it('escreve no objeto recebido (sem alocar por frame)', () => {
    const out = { rms: 0, peak: 0 }
    expect(computeLevels(new Float32Array([0.5, -0.5]), out)).toBe(out)
    expect(out.rms).toBeCloseTo(0.5)
  })
})

describe('conversões de dB', () => {
  it('linear ↔ dB', () => {
    expect(linToDb(1)).toBe(0)
    expect(linToDb(0.5)).toBeCloseTo(-6.02, 2)
    expect(dbToLin(-6.0206)).toBeCloseTo(0.5, 3)
  })

  it('zero e negativos vão para o piso', () => {
    expect(linToDb(0)).toBe(DB_FLOOR)
    expect(linToDb(-1)).toBe(DB_FLOOR)
    expect(linToDb(1e-12)).toBe(DB_FLOOR)
  })

  it('posição no medidor (escala −60…0 dBFS)', () => {
    expect(meterPosition(-80)).toBe(0)
    expect(meterPosition(-60)).toBe(0)
    expect(meterPosition(-30)).toBeCloseTo(0.5)
    expect(meterPosition(0)).toBe(1)
    expect(meterPosition(3)).toBe(1)
  })
})
