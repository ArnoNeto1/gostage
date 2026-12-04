import { describe, expect, it } from 'vitest'
import { energyChangeDb, musicEnd, musicStart, pauseNear, typicalLevelDb } from '../src/audio/transition/energy'
import type { AssetWaveform } from '../src/domain/types'
import { waveformOf } from './rhythmFixtures'

const empty: AssetWaveform = { duration: 0, peak: new Uint8Array(0), rms: new Uint8Array(0) }
const zeros: AssetWaveform = { duration: 10, peak: new Uint8Array(200), rms: new Uint8Array(200) }

describe('typicalLevelDb', () => {
  it('é o percentil 90 dos dB; sem bins vale -60', () => {
    const wf = waveformOf(10, [{ to: 9.5, db: -20 }, { to: 10, db: -6 }])
    expect(typicalLevelDb(wf, 0, 10)).toBeCloseTo(-20, 0)
    expect(typicalLevelDb(wf, 0, 10)).toBeLessThan(-6)
    expect(typicalLevelDb(empty, 0, 10)).toBe(-60)
    expect(typicalLevelDb(wf, 50, 60)).toBe(-60)
  })
})

describe('musicStart / musicEnd', () => {
  it('fade-out longo: acaba antes do fim do arquivo, mas nunca mais de 20 s antes', () => {
    const wf = waveformOf(200, [{ to: 150, db: -12 }, { to: 200, db: -70 }])
    expect(musicEnd(wf, 0, 200)).toBeCloseTo(180, 0)
    const short = waveformOf(200, [{ to: 190, db: -12 }, { to: 200, db: -70 }])
    expect(musicEnd(short, 0, 200)).toBeCloseTo(190, 0)
  })
  it('musicEnd sem bin acima do limiar vale regionEnd', () => {
    expect(musicEnd(empty, 0, 30)).toBe(30)
  })
  it('silêncio inicial de 2 s: começa em ~2', () => {
    const wf = waveformOf(60, [{ to: 2, db: -70 }, { to: 60, db: -12 }])
    expect(musicStart(wf, 0, 60)).toBeCloseTo(2, 1)
  })
  it('introdução baixa de 15 s vale regionStart', () => {
    const wf = waveformOf(60, [{ to: 15, db: -50 }, { to: 60, db: -12 }])
    expect(musicStart(wf, 0, 60)).toBe(0)
  })
  it('forma de onda vazia ou toda zero não quebra', () => {
    for (const wf of [empty, zeros]) {
      const s = musicStart(wf, 0, 10)
      const e = musicEnd(wf, 0, 10)
      expect(Number.isFinite(s)).toBe(true)
      expect(Number.isFinite(e)).toBe(true)
    }
  })
})

describe('pauseNear', () => {
  it('acha a pausa de fala (queda funda de 0,4 s)', () => {
    const wf = waveformOf(20, [{ to: 8, db: -15 }, { to: 8.4, db: -55 }, { to: 20, db: -15 }])
    const pause = pauseNear(wf, 0, 20, 7)
    expect(pause).not.toBeNull()
    expect(pause).toBeGreaterThan(8)
    expect(pause).toBeLessThan(8.5)
  })
  it('empate de profundidade vai para a pausa mais perto do alvo', () => {
    const wf = waveformOf(30, [
      { to: 5, db: -15 }, { to: 5.5, db: -55 },
      { to: 20, db: -15 }, { to: 20.5, db: -55 },
      { to: 30, db: -15 },
    ])
    expect(pauseNear(wf, 0, 30, 19)).toBeGreaterThan(20)
    expect(pauseNear(wf, 0, 30, 4)).toBeLessThan(6)
  })
  it('sem pausa (nível parado) ou sem dados dá null', () => {
    expect(pauseNear(waveformOf(20, [{ to: 20, db: -15 }]), 0, 20, 10)).toBeNull()
    expect(pauseNear(empty, 0, 20, 10)).toBeNull()
    expect(pauseNear(zeros, 0, 10, 5)).toBeNull()
  })
})

describe('energyChangeDb', () => {
  it('média depois menos média antes', () => {
    const wf = waveformOf(20, [{ to: 10, db: -30 }, { to: 20, db: -12 }])
    expect(energyChangeDb(wf, 10, 4)).toBeCloseTo(18, 0)
    expect(energyChangeDb(wf, 5, 2)).toBeCloseTo(0, 5)
  })
  it('fora do arquivo ou vazio dá 0', () => {
    expect(energyChangeDb(empty, 5, 2)).toBe(0)
    expect(energyChangeDb(waveformOf(10, [{ to: 10, db: -12 }]), 0, 2)).toBe(0)
    expect(energyChangeDb(zeros, 5, 2)).toBe(0)
  })
})
