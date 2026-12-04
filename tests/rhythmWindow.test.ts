import { describe, expect, it } from 'vitest'
import { phaseDownbeats, snapToGrid, windowMetrics } from '../src/audio/transition/rhythmWindow'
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
    // Índices da grade 0, 5, 7, 12, 17, 20: nenhuma fase passa de 50% em mod 4, 3 ou 2.
    const base = gridRhythm({ bpm: 100, beatsPerBar: 4, from: 0, to: 40 })
    const downbeats = Float32Array.from([0, 3, 4.2, 7.2, 10.2, 12])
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

  describe('análise tolerante', () => {
    it('1 batida a cada 3 pulada (intervalos 1× e 2×) segue com bpm 136', () => {
      const base = gridRhythm({ bpm: 136, beatsPerBar: 4, from: 0, to: 60 })
      const rhythm = {
        ...base,
        beats: base.beats.filter((_, i) => i % 3 !== 2),
        strength: base.strength.filter((_, i) => i % 3 !== 2),
      }
      const m = windowMetrics(rhythm, 0, 60)
      expect(m.confidence).not.toBe('none')
      expect(Math.abs((m.bpm ?? 0) - 136)).toBeLessThan(1)
    })
    it('30% dos tempos fortes deslocados 1 batida: compasso 4 e barPhase certa', () => {
      const base = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 90 })
      const period = 0.5
      const downbeats = Float32Array.from(base.downbeats, (t, i) => (i % 10 < 3 ? t + period : t))
      const m = windowMetrics({ ...base, downbeats }, 0, 90)
      expect(m.confidence).toBe('beat')
      expect(m.beatsPerBar).toBe(4)
      const grid = m.grid
      if (!grid) throw new Error('sem grade')
      expect(m.barPhase).toBe((((Math.round((0.5 - grid.origin) / grid.period) % 4) + 4) % 4))
    })
    it('phaseDownbeats tira os deslocados e mantém os da fase', () => {
      const base = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 90 })
      const downbeats = Float32Array.from(base.downbeats, (t, i) => (i % 10 < 3 ? t + 0.5 : t))
      const rhythm = { ...base, downbeats }
      const kept = phaseDownbeats(rhythm, windowMetrics(rhythm, 0, 90))
      const expected = base.downbeats.filter((_, i) => i % 10 >= 3)
      expect(Array.from(kept)).toEqual(Array.from(expected))
    })
    it('phaseDownbeats sem compasso devolve os do modelo', () => {
      const base = gridRhythm({ bpm: 100, beatsPerBar: 4, from: 0, to: 30 })
      const rhythm = { ...base, downbeats: new Float32Array(0) }
      expect(phaseDownbeats(rhythm, windowMetrics(rhythm, 0, 30))).toBe(rhythm.downbeats)
    })
    it('tempos fortes a cada 2 batidas dão compasso 2 (share4 < 0,6)', () => {
      const m = windowMetrics(gridRhythm({ bpm: 100, beatsPerBar: 2, from: 0, to: 60 }), 0, 60)
      expect(m.beatsPerBar).toBe(2)
      expect(m.barPhase).toBe(0)
    })
  })
})
