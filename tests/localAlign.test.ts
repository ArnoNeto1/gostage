import { describe, expect, it } from 'vitest'
import {
  beatTrade,
  entryGrid,
  exitGrid,
  exitPoint,
  isSteady,
  localAlign,
  type EntrySide,
  type ExitSide,
  type WindowTrade,
} from '../src/audio/transition/localAlign'
import { localGrid, snapToGrid } from '../src/audio/transition/rhythmWindow'
import { RHYTHM_VERSION, type AnalyzedRhythm } from '../src/domain/rhythm'

// Pontos e velocidade da troca alinhada pelas grades locais: a grade local (rhythmWindow.ts), os trechos que
// soam na troca, o tempo forte de saída D, a troca em volta dele e a velocidade (localAlign.ts). Batidas
// sintéticas em múltiplos de 20 ms, como o modelo.

const q = (t: number): number => Math.round(t / 0.02) * 0.02

/** Batidas a cada `period` de `from` até `to` (inclusive). */
function run(from: number, to: number, period: number): number[] {
  const beats: number[] = []
  for (let k = 0; from + k * period <= to + 1e-9; k++) beats.push(from + k * period)
  return beats
}

/** Ritmo com as batidas e os tempos fortes dados (força 200). */
function rhythmOf(beats: number[], downbeats: number[]): AnalyzedRhythm {
  return {
    status: 'analyzed',
    version: RHYTHM_VERSION,
    beats: Float32Array.from(beats.map(q)),
    downbeats: Float32Array.from(downbeats.map(q)),
    strength: new Uint8Array(beats.length).fill(200),
  }
}

/** Tempo forte a cada 4 batidas, a partir da primeira. */
const inFours = (beats: number[]): AnalyzedRhythm => rhythmOf(beats, beats.filter((_, i) => i % 4 === 0))

/** Faixa regular de 120 s a partir de 0,5 s (tempo forte a cada 4), sem as batidas em `gap` (s). */
function track(period: number, gap: [number, number] = [0, 0]): AnalyzedRhythm {
  const keep = (t: number): boolean => t < gap[0] || t > gap[1]
  return rhythmOf(run(0.5, 119.5, period).filter(keep), run(0.5, 119.5, 4 * period).filter(keep))
}

const A120 = track(0.5)
const B120 = track(0.5)

/** A sai em volta do tempo forte de 110,5 s (ponto de hoje 112 s), em 4/4 com período de 0,5 s pela janela; troca até 8 s. */
const exit = (rhythm = A120, extra: Partial<ExitSide> = {}): ExitSide => ({
  rhythm,
  downbeat: 110.5,
  beatsPerBar: 4,
  period: 0.5,
  todayPoint: 112,
  longest: 8,
  end: 119.95,
  ...extra,
})

/** B pela grade local do trecho dela: o primeiro tempo forte 0,5 s depois do começo, período de 0,5 s. */
const entry = (extra: Partial<EntrySide> = {}): EntrySide => ({ lead: 0.5, period: 0.5, ...extra })

/** A troca pelas janelas: de 110 s, com 0,5 s de anacruse de B antes de D e 3 compassos de A depois (6,5 s), mesma oitava. */
const TRADE: WindowTrade = { exitAt: 110, crossfade: 6.5, rate: 1, bars: 3, octave: 1 }

describe('localGrid', () => {
  const beats140 = inFours(run(0.5, 30, 60 / 140))

  it('140 BPM em múltiplos de 20 ms: o período a menos de 1 ms, as batidas a até 15 ms da grade, sem pausa', () => {
    const local = localGrid(beats140, 2, 8)
    if (!local) throw new Error('sem grade local')
    expect(local.count).toBe(14)
    expect(Math.abs(local.grid.period - 60 / 140)).toBeLessThan(0.001)
    expect(local.maxResidual).toBeLessThanOrEqual(0.015)
    expect(local.maxGapBeats).toBeLessThan(1.1)
    expect(isSteady(local)).toBe(true)
  })

  it('só conta as batidas do trecho: com menos de 6, null', () => {
    expect(localGrid(beats140, 2, 4)).toBeNull()
    expect(localGrid(beats140, 40, 60)).toBeNull()
  })

  it('uma batida pulada passa (2 tempos sem batida); uma pausa de 4 tempos não', () => {
    const skipped = localGrid(track(0.5, [3.9, 4.1]), 1, 9)
    expect(skipped?.maxGapBeats).toBeCloseTo(2, 6)
    expect(isSteady(skipped)).toBe(true)
    const paused = localGrid(track(0.5, [3.9, 5.1]), 1, 9)
    expect(paused?.maxGapBeats).toBeCloseTo(4, 6)
    expect(isSteady(paused)).toBe(false)
  })

  it('a batida espúria a 80 ms de uma verdadeira sai da conta', () => {
    const beats = run(0.5, 119.5, 0.5)
    const local = localGrid(inFours([...beats.slice(0, 8), 4.42, ...beats.slice(8)]), 1, 9)
    expect(local?.count).toBe(17)
    expect(local?.maxResidual).toBeLessThan(0.001)
  })

  it('uma batida a 60 ms da grade passa (medida com ruído); duas a mais de 40 ms, ou uma a mais de 70 ms, não', () => {
    const moved = (shifts: Record<number, number>) => localGrid(inFours(run(0.5, 119.5, 0.5).map((t) => shifts[t] ?? t)), 1, 9)
    const one = moved({ 4.5: 4.56 })
    expect(one?.maxResidual).toBeGreaterThan(0.04)
    expect(one?.maxResidual).toBeLessThanOrEqual(0.07)
    expect(isSteady(one)).toBe(true)
    expect(isSteady(moved({ 4.5: 4.56, 6.5: 6.56 }))).toBe(false)
    const far = moved({ 4.5: 4.6 })
    expect(far?.maxResidual).toBeGreaterThan(0.07)
    expect(isSteady(far)).toBe(false)
  })

  it('isSteady(null) é falso', () => {
    expect(isSteady(null)).toBe(false)
  })
})

describe('exitGrid e entryGrid: o trecho que soa na troca', () => {
  it('A firme no trecho da troca: a grade local; com uma batida 100 ms fora dela, null', () => {
    expect(exitGrid(A120, 110, 6.5, 0.5)?.period).toBeCloseTo(0.5, 6)
    expect(exitGrid(inFours(run(0.5, 119.5, 0.5).map((t) => (t === 113 ? 113.1 : t))), 110, 6.5, 0.5)).toBeNull()
  })

  it('no corte de 0,08 s, o trecho de A vai ao menos 8 tempos para trás de D', () => {
    // Só [D − 1,08, D] teria 3 batidas, menos que as 6 da grade local.
    const grid = exitGrid(A120, 110.42, 0.08, 0.5)
    if (!grid) throw new Error('sem grade')
    expect(snapToGrid(110.5, grid)).toBeCloseTo(110.5, 6)
  })

  it('B firme do começo dela até o fim da troca e mais 8 tempos: a grade; com uma pausa nesse trecho, null', () => {
    // Parada de 2 s (6 a 8 s): dentro do trecho da troca na batida (até 6,5 + 4 s), fora do trecho do corte (até 4,08 s).
    const stop = track(0.5, [6.2, 7.8])
    expect(entryGrid(B120, 0, 6.5, 0.5)?.period).toBeCloseTo(0.5, 6)
    expect(entryGrid(stop, 0, 6.5, 0.5)).toBeNull()
    expect(entryGrid(stop, 0, 0.08, 0.5)).not.toBeNull()
  })

  it('B a 60 BPM e troca curta: o trecho vai até 8 tempos de B depois dela', () => {
    expect(entryGrid(track(1), 0, 0.08, 1)?.period).toBeCloseTo(1, 6)
  })
})

describe('exitPoint: o tempo forte de saída D na grade local', () => {
  it('vai para o ponto da grade local, mas nunca para depois do ponto de hoje: volta um compasso', () => {
    // A com as batidas 20 ms depois (0,52 + 0,5·n): o tempo forte de 112 s iria para 112,02 s.
    const shifted = inFours(run(0.52, 119.52, 0.5))
    const grid = exitGrid(shifted, 110, 6.5, 0.5)
    if (!grid) throw new Error('sem grade')
    expect(exitPoint(112, grid, 4, 112)).toBeCloseTo(110.02, 4)
    expect(exitPoint(110.5, grid, 4, 112)).toBeCloseTo(110.52, 4)
  })
})

describe('beatTrade: a troca na batida em volta de D', () => {
  it('a anacruse de B antes de D e o maior número de compassos inteiros depois que cabe em N', () => {
    expect(beatTrade(110.5, 0.5, 2, 1, 8, 119.95)).toEqual({ exitAt: 110, crossfade: 6.5, rate: 1, bars: 3 })
    expect(beatTrade(110.5, 0, 2, 1, 8, 119.95)).toEqual({ exitAt: 110.5, crossfade: 8, rate: 1, bars: 4 })
  })

  it('sem passar do fim da região de A, e no máximo `cap` compassos', () => {
    expect(beatTrade(110.5, 0, 2, 1, 8, 115)).toMatchObject({ crossfade: 4, bars: 2 })
    expect(beatTrade(110.5, 0, 2, 1, 8, 119.95, 2)).toMatchObject({ crossfade: 4, bars: 2 })
  })

  it('com B mais lenta (0,95), a anacruse dura 0,5/0,95 s de A, e a troca ainda cabe em N', () => {
    const trade = beatTrade(110.5, 0.5, 2, 0.95, 8, 119.95)
    expect(trade).toMatchObject({ rate: 0.95, bars: 3, exitAt: expect.closeTo(110.5 - 0.5 / 0.95, 6) })
    expect(trade?.crossfade).toBeLessThanOrEqual(8)
  })

  it('as batidas se afastam até 30 ms no fim da troca (contado de D): velocidade normal; mais, a da próxima', () => {
    // 4 compassos de 2 s depois de D: 120 → 120,2 se afastam 13 ms; 120 → 120,5, 33 ms.
    expect(beatTrade(110.5, 0, 2, 120 / 120.2, 8, 119.95)?.rate).toBe(1)
    expect(beatTrade(110.5, 0, 2, 120 / 120.5, 8, 119.95)?.rate).toBeCloseTo(120 / 120.5, 9)
  })

  it('sem um compasso inteiro depois da anacruse: null', () => {
    expect(beatTrade(110.5, 0.5, 2, 1, 2.4, 119.95)).toBeNull()
  })
})

describe('localAlign: a troca na batida pelas grades locais', () => {
  it('as duas firmes: D e a troca pelas grades locais, na velocidade normal', () => {
    expect(localAlign(exit(), entry(), TRADE)).toEqual({ kind: 'beat', exitAt: expect.closeTo(110, 6), crossfade: expect.closeTo(6.5, 6), rate: 1 })
  })

  it('D no ponto da grade local de A: com as batidas 20 ms depois, a troca começa 20 ms depois', () => {
    const shifted = inFours(run(0.52, 119.52, 0.5))
    expect(localAlign(exit(shifted, { downbeat: 110.52 }), entry(), TRADE)).toMatchObject({ kind: 'beat', exitAt: expect.closeTo(110.02, 4) })
  })

  it('D pode passar do ponto de hoje pela anacruse de B; a saída não passa', () => {
    // D = 112,5 s e 0,5 s de anacruse: a troca começa no ponto de hoje (112 s).
    expect(localAlign(exit(A120, { downbeat: 112.5 }), entry(), { ...TRADE, exitAt: 112 })).toEqual({
      kind: 'beat',
      exitAt: expect.closeTo(112, 6),
      crossfade: expect.closeTo(6.5, 6),
      rate: 1,
    })
  })

  it('a grade local leva a saída para depois do ponto de hoje: volta um compasso; só por arredondamento, fica nele', () => {
    // A com as batidas 20 ms depois: D = 112,52 s levaria a saída a 112,02 s.
    const shifted = inFours(run(0.52, 119.52, 0.5))
    expect(localAlign(exit(shifted, { downbeat: 112.52 }), entry(), { ...TRADE, exitAt: 112.02 })).toMatchObject({ exitAt: expect.closeTo(110.02, 4) })
    // 0,05 ms depois do ponto de hoje (arredondamento): a saída fica no ponto de hoje.
    const rounded = localAlign(exit(A120, { downbeat: 112.5 }), entry({ lead: 0.49995 }), { ...TRADE, exitAt: 112 })
    expect(rounded).toMatchObject({ kind: 'beat', exitAt: 112 })
  })

  it('A que freia na troca: sem o encurtamento da troca e sem corte, frase (o trecho de A não é firme)', () => {
    // De 113,5 s em diante o modelo marca as batidas cada vez mais atrasadas (20, 60, 120 e 200 ms).
    const late = new Map([[113.5, 113.52], [114, 114.06], [114.5, 114.62], [115, 115.2]])
    const braking = inFours(run(0.5, 119.5, 0.5).map((t) => late.get(t) ?? t))
    expect(localAlign(exit(braking), entry(), TRADE)).toEqual({ kind: 'phrase' })
  })

  it('B a 125 BPM contra A a 120: a próxima a 0,96, com a anacruse dela na velocidade dela', () => {
    expect(localAlign(exit(), entry({ period: 0.48 }), TRADE)).toEqual({
      kind: 'beat',
      exitAt: expect.closeTo(110.5 - 0.5 / 0.96, 6),
      crossfade: expect.closeTo(6 + 0.5 / 0.96, 6),
      rate: expect.closeTo(0.96, 6),
    })
  })

  it('oitavas: B a 62,5 com k = ½ toca a 0,96; A a 60 e B a 115,4 com k = 2, a 1,04', () => {
    expect(localAlign(exit(), entry({ period: 0.96 }), { ...TRADE, octave: 0.5 })).toMatchObject({ kind: 'beat', rate: expect.closeTo(0.96, 6) })
    // A a 60 BPM: tempo forte de saída em 108,5 s, 1 compasso de 4 s depois da anacruse de B.
    const a60 = exit(track(1), { downbeat: 108.5, period: 1 })
    const trade60: WindowTrade = { exitAt: 108, crossfade: 4.5, rate: 1, bars: 1, octave: 2 }
    expect(localAlign(a60, entry({ period: 0.52 }), trade60)).toMatchObject({ kind: 'beat', rate: expect.closeTo(1.04, 6) })
  })

  it('as batidas se afastam até 30 ms no fim da troca: velocidade normal', () => {
    // 120 → 120,2 BPM: 0,17% nos 6 s depois de D são 10 ms.
    expect(localAlign(exit(), entry({ period: 60 / 120.2 }), TRADE)).toMatchObject({ kind: 'beat', rate: 1 })
  })

  it('andamentos locais mais de 8% longe: corte, andamentos diferentes', () => {
    expect(localAlign(exit(), entry({ period: 0.56 }), TRADE)).toEqual({ kind: 'cut', reason: 'tempo' })
  })

  it('no máximo os compassos das janelas; sem um compasso inteiro, corte', () => {
    expect(localAlign(exit(), entry(), { ...TRADE, bars: 2 })).toMatchObject({ kind: 'beat', crossfade: expect.closeTo(4.5, 6) })
    expect(localAlign(exit(A120, { longest: 2.4 }), entry(), TRADE)).toEqual({ kind: 'cut', reason: 'drift' })
  })
})
