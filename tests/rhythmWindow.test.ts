import { describe, expect, it } from 'vitest'
import { phaseDownbeats, snapToGrid, steadyWindow, votePeriod, windowMetrics } from '../src/audio/transition/rhythmWindow'
import type { AnalyzedRhythm } from '../src/domain/rhythm'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import { gridRhythm } from './rhythmFixtures'

const q = (t: number): number => Math.round(t / 0.02) * 0.02

/** Ritmo de batidas e tempos fortes dados (força 255), com os tempos em múltiplos de 20 ms como o modelo. */
function rhythmOf(beats: number[], downbeats: number[]): AnalyzedRhythm {
  return {
    status: 'analyzed',
    version: RHYTHM_VERSION,
    beats: Float32Array.from(beats.map(q)),
    downbeats: Float32Array.from(downbeats.map(q)),
    strength: new Uint8Array(beats.length).fill(255),
  }
}

/** Batidas a cada `period` de `from` até `to` (exclusive); tempos fortes quando o índice cumpre `isDown`. */
function run(from: number, to: number, period: number, isDown: (i: number, t: number) => boolean): { beats: number[]; downs: number[] } {
  const beats: number[] = []
  const downs: number[] = []
  for (let i = 0; from + i * period < to; i++) {
    const t = from + i * period
    beats.push(t)
    if (isDown(i, t)) downs.push(t)
  }
  return { beats, downs }
}

/** PRNG determinístico (mulberry32): o mesmo `seed` dá sempre a mesma sequência em [0, 1). */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * O voto de antes (e53cda0): cada intervalo contra todos, O(n²), mais a linha do piso de n1 (25% dos
 * intervalos). Referência para o voto pelos valores distintos.
 */
function referenceVote(intervals: number[]): number {
  let best: { c: number; n1: number; score: number } | null = null
  for (const c of intervals) {
    let n1 = 0
    let n2 = 0
    for (const d of intervals) {
      if (Math.abs(d - c) <= 0.08 * c) n1++
      else if (Math.abs(d - 2 * c) <= 0.08 * 2 * c) n2++
    }
    const score = n1 + n2
    if (n1 < 0.25 * intervals.length) continue
    if (!best || score > best.score || (score === best.score && n1 > best.n1)) best = { c, n1, score }
  }
  if (!best) return 0
  const c = best.c
  const close = intervals.filter((d) => Math.abs(d - c) <= 0.08 * c)
  return close.reduce((x, y) => x + y, 0) / close.length
}

/** Intervalos variados: batidas do modelo (Float32, 20 ms) com ruído, puladas, extras, espúrias, ruído puro e empates. */
function votingCases(): number[][] {
  const cases: number[][] = [[], [0.5], [0.5, 0.5], [0, 0, 0.5], [1, 2], [2, 1], [0.5, 0.25, 0.25, 0.5], [0.25, 0.5, 0.5, 0.25]]
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed)
    const period = 0.3 + next() * 0.9
    const count = 20 + Math.floor(next() * 300)
    const times: number[] = []
    for (let t = 0.5 + next() * 3; times.length < count; t += period) {
      const roll = next()
      if (roll < 0.15 * (seed % 4)) continue // batida pulada
      times.push(t + (next() - 0.5) * 0.06)
      if (roll > 0.97) times.push(t + period / 2) // batida extra no meio
      if (roll > 0.94 && roll <= 0.97) times.push(t + 0.08) // espúria colada
    }
    const model = Float32Array.from(times.map((t) => Math.round(t / 0.02) * 0.02).sort((x, y) => x - y))
    const intervals: number[] = []
    for (let k = 1; k < model.length; k++) intervals.push((model[k] ?? 0) - (model[k - 1] ?? 0))
    cases.push(intervals)
    cases.push(Array.from({ length: 5 + seed * 3 }, () => 0.1 + next() * 1.5))
  }
  return cases
}

describe('votePeriod', () => {
  it('pelos valores distintos dá o mesmo período que o voto intervalo a intervalo, também nos empates', () => {
    for (const intervals of votingCases()) expect(votePeriod(intervals)).toBe(referenceVote(intervals))
  })

  it('uma batida extra no meio não ganha o voto: o candidato precisa de 25% dos intervalos perto dele (n1)', () => {
    // 120 BPM com uma batida extra no meio de dois tempos: 0,25 s teria n1 = 2 e n2 = 58.
    const intervals = [...Array<number>(29).fill(0.5), 0.25, 0.25, ...Array<number>(29).fill(0.5)]
    expect(votePeriod(intervals)).toBe(0.5)
    // Nenhum valor com 25% dos intervalos perto dele: sem período.
    expect(votePeriod([0.3, 0.5, 0.7, 0.9, 1.1, 1.3, 1.5, 1.7])).toBe(0)
  })
})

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
    const beats = base.beats.map((t, i) => t + (Math.sin(i * 12.9898) * 43758.5453 % 1) * 0.2)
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
  describe('trecho firme', () => {
    it('batida pulada em mais da metade dos intervalos: período votado 0,43 s, compasso 4', () => {
      const beats: number[] = []
      const downs: number[] = []
      for (let i = 0; i < 40; i++) {
        if (i < 28 && i % 2 === 1) continue
        beats.push(1 + 0.43 * i)
        if (i % 4 === 0) downs.push(1 + 0.43 * i)
      }
      const m = windowMetrics(rhythmOf(beats, downs), 0, 30)
      expect(m.confidence).toBe('beat')
      expect(Math.abs((m.bpm ?? 0) - 139.5)).toBeLessThan(1)
      expect(m.beatsPerBar).toBe(4)
    })

    it('uma batida extra no meio de dois tempos não vira metade do período (120 e 90 BPM)', () => {
      for (const bpm of [120, 90]) {
        const period = 60 / bpm
        const { beats, downs } = run(0.5, 30.5, period, (i) => i % 4 === 0)
        // Exatamente no meio; o modelo a marca no quadro de 20 ms mais perto.
        const extra = (beats[30] ?? 0) + period / 2
        const m = windowMetrics(rhythmOf([...beats, extra].sort((x, y) => x - y), downs), 0, 31)
        expect(m.confidence, `${bpm} BPM`).toBe('beat')
        expect(Math.abs((m.bpm ?? 0) - bpm), `${bpm} BPM`).toBeLessThan(0.5)
      }
    })

    it('pausa na introdução: as batidas depois da pausa ficam a 15 ms da grade', () => {
      const after = run(5.8, 25.01, 0.5, (i) => i % 4 === 0)
      const beats = [1, 1.5, 2, 2.5, ...after.beats]
      const m = windowMetrics(rhythmOf(beats, [1, ...after.downs]), 0, 25)
      const grid = m.grid
      if (!grid) throw new Error('sem grade')
      for (const t of after.beats) expect(Math.abs(q(t) - snapToGrid(q(t), grid))).toBeLessThanOrEqual(0.015)
    })

    const slowEnd = (): AnalyzedRhythm => {
      const fast = run(0, 20, 0.43, (i) => i % 4 === 0)
      const slow = run(20, 28, 0.5, () => false)
      const downs = [...fast.downs]
      slow.beats.forEach((t, i) => {
        if (i % 4 === 0) downs.push(t)
      })
      return rhythmOf([...fast.beats, ...slow.beats], downs)
    }

    it('final mais lento: a janela toda dá none, a janela do fim firme', () => {
      const rhythm = slowEnd()
      expect(windowMetrics(rhythm, 0, 28).confidence).toBe('none')
      const w = steadyWindow(rhythm, 0, 28, 'end')
      expect(w.metrics.confidence).toBe('beat')
      expect(Math.abs((w.metrics.bpm ?? 0) - 139.5)).toBeLessThan(1)
      expect(w.to).toBeLessThanOrEqual(22)
      expect(w.metrics.steadyTo).not.toBeNull()
      expect(w.metrics.steadyTo ?? 99).toBeLessThanOrEqual(20.1)
    })

    it('final mais lento: uma batida que cai na grade por acaso no meio dele não estende o trecho firme', () => {
      // Em [8, 22], depois de 19,78 s: 20,0 (fora), 20,5 (fora), 21,0 (fora), 21,5 (na grade), 22,0 (fora).
      const m = windowMetrics(slowEnd(), 8, 22)
      expect(m.confidence).toBe('beat')
      expect(m.steadyTo ?? 99).toBeLessThanOrEqual(19.8)
    })

    it('fase dos tempos fortes muda no meio: a janela toda dá pulse, o fim dá beat 4', () => {
      const period = 60 / 131.5
      const all = run(0.5, 30, period, () => false)
      const downs = all.beats.filter((t, i) => (t < 15 ? i % 4 === 0 : i % 4 === 3))
      const rhythm = rhythmOf(all.beats, downs)
      expect(windowMetrics(rhythm, 0, 30).confidence).toBe('pulse')
      const w = steadyWindow(rhythm, 0, 30, 'end')
      expect(w.metrics.confidence).toBe('beat')
      expect(w.metrics.beatsPerBar).toBe(4)
      const grid = w.metrics.grid
      const late = Array.from(rhythm.downbeats).find((t) => t > 20)
      if (!grid || late === undefined) throw new Error('sem grade')
      expect(w.metrics.barPhase).toBe((((Math.round((late - grid.origin) / grid.period) % 4) + 4) % 4))
    })

    it('janela toda firme: steadyWindow devolve a própria janela e steadyFrom/steadyTo = from/to', () => {
      const rhythm = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 1, to: 59 })
      const w = steadyWindow(rhythm, 0, 60, 'end')
      expect(w).toMatchObject({ from: 0, to: 60 })
      expect(w.metrics).toMatchObject({ confidence: 'beat', steadyFrom: 0, steadyTo: 60 })
      expect(steadyWindow(rhythm, 0, 60, 'start').from).toBe(0)
    })

    it('sem grade, steadyFrom e steadyTo são null', () => {
      const m = windowMetrics(gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 3 }), 0, 10)
      expect(m).toMatchObject({ steadyFrom: null, steadyTo: null })
    })

    it('o começo bagunçado tira steadyFrom das batidas fora da grade (side start acha a janela firme)', () => {
      const messy = [0.2, 0.9, 1.1]
      const good = run(3, 40, 0.5, (i) => i % 4 === 0)
      const rhythm = rhythmOf([...messy, ...good.beats], good.downs)
      const m = windowMetrics(rhythm, 0, 40)
      expect(m.steadyFrom ?? 0).toBeGreaterThan(2.9)
      const w = steadyWindow(rhythm, 0, 40, 'start')
      expect(w.metrics.confidence).toBe('beat')
    })
  })
})
