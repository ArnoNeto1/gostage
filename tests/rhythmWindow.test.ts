import { describe, expect, it } from 'vitest'
import { snapToGrid, windowMetrics } from '../src/audio/transition/rhythmWindow'
import type { AnalyzedRhythm } from '../src/domain/rhythm'
import { gridRhythm } from './rhythmFixtures'

describe('windowMetrics', () => {
  it('120 BPM em 4/4 vira beat (bpm 120, 4, 2 s)', () => {
    const m = windowMetrics(gridRhythm({ bpm: 120, beatsPerBar: 4, from: 1, to: 60 }), 0, 60)
    expect(m.confidence).toBe('beat')
    expect(m.bpm).toBeCloseTo(120, 3)
    expect(m.beatsPerBar).toBe(4)
    expect(m.barSeconds).toBeCloseTo(2, 3)
    expect(m.grid).not.toBeNull()
  })
  it('valsa a 90 vira beat com 3', () => {
    const m = windowMetrics(gridRhythm({ bpm: 90, beatsPerBar: 3, from: 0.5, to: 60 }), 0, 60)
    expect(m.confidence).toBe('beat')
    expect(m.beatsPerBar).toBe(3)
    expect(m.barSeconds).toBeCloseTo(2, 3)
  })
  it('batidas de 122 BPM arredondadas a 20 ms: bpm 122 ± 0,2 e snapToGrid a menos de 3 ms', () => {
    const exact = gridRhythm({ bpm: 122, beatsPerBar: 4, from: 0.3, to: 90 })
    const rhythm = gridRhythm({ bpm: 122, beatsPerBar: 4, from: 0.3, to: 90, quantize: true })
    const m = windowMetrics(rhythm, 0, 90)
    expect(m.confidence).toBe('beat')
    expect(Math.abs((m.bpm ?? 0) - 122)).toBeLessThan(0.2)
    const grid = m.grid
    if (!grid) throw new Error('sem grade')
    for (const t of exact.beats) expect(Math.abs(snapToGrid(t, grid) - t)).toBeLessThan(0.003)
    expect(Math.abs(snapToGrid(40.001, grid) - snapToGrid(40.009, grid))).toBeLessThan(1e-9)
  })
  it('batidas irregulares dão none', () => {
    const base = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 30 })
    const beats = base.beats.map((t, i) => t + ((i * 7) % 5) * 0.06)
    expect(windowMetrics({ ...base, beats }, 0, 30).confidence).toBe('none')
  })
  it('regulares sem tempos fortes dão pulse', () => {
    const base = gridRhythm({ bpm: 100, beatsPerBar: 4, from: 0, to: 30 })
    const m = windowMetrics({ ...base, downbeats: new Float32Array(0) }, 0, 30)
    expect(m.confidence).toBe('pulse')
    expect(m.bpm).toBeCloseTo(100, 3)
    expect(m.grid).not.toBeNull()
    expect(m.beatsPerBar).toBeNull()
  })
  it('compassos desiguais dão pulse', () => {
    const base = gridRhythm({ bpm: 100, beatsPerBar: 4, from: 0, to: 40 })
    const downbeats = Float32Array.from([0, 2.4, 3.6, 8.4, 9.6])
    expect(windowMetrics({ ...base, downbeats }, 0, 40).confidence).toBe('pulse')
  })
  it('ignora batida extra ~80 ms antes de cada terceira (saída real do modelo)', () => {
    for (const bpm of [122, 120]) {
      const base = gridRhythm({ bpm, beatsPerBar: 4, from: 20, to: 80, quantize: true })
      const beats: number[] = []
      const strength: number[] = []
      base.beats.forEach((t, i) => {
        if (i % 3 === 2) {
          beats.push(t - 0.08)
          strength.push(120)
        }
        beats.push(t)
        strength.push(200)
      })
      const m = windowMetrics(
        { ...base, beats: Float32Array.from(beats), strength: Uint8Array.from(strength) },
        0,
        100,
      )
      expect(m.confidence).toBe('beat')
      expect(Math.abs((m.bpm ?? 0) - bpm)).toBeLessThan(0.3)
      expect(m.beatsPerBar).toBe(4)
    }
  })
  it('7 batidas dão none', () => {
    expect(windowMetrics(gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 3 }), 0, 10).confidence).toBe('none')
  })
  it('batidas fracas e andamento fora de 50–220 dão none', () => {
    expect(windowMetrics(gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 30, strength: 100 }), 0, 30).confidence).toBe('none')
    expect(windowMetrics(gridRhythm({ bpm: 40, beatsPerBar: 4, from: 0, to: 60 }), 0, 60).confidence).toBe('none')
  })
  it('só conta as batidas da janela', () => {
    const rhythm = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 60 })
    expect(windowMetrics(rhythm, 100, 120).confidence).toBe('none')
  })
  it('ritmo vazio ou com uma batida não quebra', () => {
    const none: AnalyzedRhythm = { ...gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 0 }) }
    expect(windowMetrics(none, 0, 10).confidence).toBe('none')
    const empty: AnalyzedRhythm = { ...none, beats: new Float32Array(0), downbeats: new Float32Array(0), strength: new Uint8Array(0) }
    expect(windowMetrics(empty, 0, 10).confidence).toBe('none')
  })
})
