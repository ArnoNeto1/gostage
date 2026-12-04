import { describe, expect, it } from 'vitest'
import { isSteady, localAlign, type EntrySide, type ExitSide } from '../src/audio/transition/localAlign'
import { localGrid, windowMetrics } from '../src/audio/transition/rhythmWindow'
import { RHYTHM_VERSION, type AnalyzedRhythm } from '../src/domain/rhythm'

// Ajuste fino da troca "Na batida" pelo trecho da troca: a grade local (rhythmWindow.ts) e as regras de
// entrada, saída, velocidade e fase (localAlign.ts). Batidas sintéticas em múltiplos de 20 ms, como o modelo.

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

/** A sai em 96,5 s (ponto de hoje 112 s), em 4/4 com compasso de 2 s pela janela. */
const exit = (rhythm = A120, extra: Partial<ExitSide> = {}): ExitSide => ({
  rhythm,
  exitAt: 96.5,
  beatsPerBar: 4,
  barSeconds: 2,
  todayPoint: 112,
  ...extra,
})

/** B entra num tempo forte de [from, from + 8] (fase pela janela de 20 s), cabendo até `latestStart`. */
function entry(rhythm: AnalyzedRhythm, extra: Partial<EntrySide> = {}): EntrySide {
  const from = extra.from ?? 0
  return { rhythm, metrics: windowMetrics(rhythm, from, from + 20), from, to: from + 8, regionStart: from, latestStart: 100, ...extra }
}

/** A troca pelas janelas: 4 compassos de A, B na velocidade normal, mesma oitava. */
const TRADE = { crossfade: 8, rate: 1, octave: 1 }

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

describe('localAlign: entrada de B', () => {
  it('as duas firmes: saída e entrada nos pontos das grades locais, na velocidade normal', () => {
    expect(localAlign(exit(), entry(B120), TRADE)).toEqual({
      kind: 'beat',
      exitAt: expect.closeTo(96.5, 6),
      startAt: expect.closeTo(0.5, 6),
      crossfade: 8,
      rate: 1,
    })
  })

  it('pula os tempos fortes cujo trecho passa por uma pausa e fica no primeiro firme', () => {
    // Pausa de 3 s (de 3 a 6 s): os trechos que começam em 0,5 e 2,5 s passam por ela; o de 6,5 s não.
    const b = track(0.5, [3.2, 5.8])
    expect(windowMetrics(b, 0, 20).confidence).toBe('beat')
    expect(localAlign(exit(), entry(b), TRADE)).toMatchObject({ kind: 'beat', startAt: expect.closeTo(6.5, 6) })
  })

  it('nenhum tempo forte com trecho firme: corte, sem trecho firme', () => {
    // Pausa de 2 s (de 6 a 8 s): os trechos que começam em 0,5, 2,5 e 4,5 s passam todos por ela.
    expect(localAlign(exit(), entry(track(0.5, [6.2, 7.8])), TRADE)).toEqual({ kind: 'cut', reason: 'unsteady' })
  })

  it('o tempo forte firme que não deixa B tocar a troca e mais 4 s não vale: corte, sem trecho firme', () => {
    expect(localAlign(exit(), entry(B120, { latestStart: 0.4 }), TRADE)).toEqual({ kind: 'cut', reason: 'unsteady' })
  })

  it('B a 60 BPM e troca de 1 compasso (4 s): o trecho da entrada vai até 8 tempos de B, e não só 4,5 s', () => {
    // Até d + 4,5 s seriam 5 batidas, menos que as 6 da grade local.
    const a60 = track(1)
    const trade = { crossfade: 4, rate: 1, octave: 1 }
    expect(localAlign(exit(a60, { barSeconds: 4 }), entry(track(1)), trade)).toMatchObject({ kind: 'beat', startAt: expect.closeTo(0.5, 6) })
  })

  it('a entrada vai para o ponto da grade local, mas nunca para antes do Trim In', () => {
    // O modelo marcou o tempo forte de 10,5 s em 10,52 s; o Trim In está em 10,51 s.
    const b = inFours(run(10.5, 119.5, 0.5).map((t) => (t === 10.5 ? 10.52 : t)))
    expect(localAlign(exit(), entry(b, { from: 10.51 }), TRADE)).toMatchObject({ kind: 'beat', startAt: 10.51 })
  })
})

describe('localAlign: saída de A', () => {
  // A que freia: batidas de 102,5 s em diante cada vez mais atrasadas (20, 60, 120, 200 ms); a de 103,06 s já está fora.
  const late = new Map([[102.5, 102.52], [103, 103.06], [103.5, 103.62], [104, 104.2]])
  const braking = inFours(run(0.5, 119.5, 0.5).map((t) => late.get(t) ?? t))

  it('A que freia na troca: compassos inteiros antes da primeira batida a mais de 40 ms da grade do 1º compasso', () => {
    expect(localAlign(exit(braking), entry(B120), TRADE)).toMatchObject({ kind: 'beat', exitAt: expect.closeTo(96.5, 6), crossfade: expect.closeTo(6, 6) })
  })

  it('em 2/4 a 120 BPM, a grade do 1º compasso também tem 8 batidas: a troca encurta em vez de cortar', () => {
    // Só [exitAt − 1, exitAt + 1 compasso de 1 s] seriam 5 batidas; com 8 tempos, de exitAt − 3 s.
    expect(localAlign(exit(braking, { beatsPerBar: 2, barSeconds: 1 }), entry(B120), TRADE)).toMatchObject({
      kind: 'beat',
      crossfade: expect.closeTo(6, 6),
    })
  })

  it('A fora da grade já no primeiro compasso: corte, sem trecho firme', () => {
    // A batida de 97 s a 100 ms da grade (uma só a até 70 ms passaria como ruído de medida).
    const a = inFours(run(0.5, 119.5, 0.5).map((t) => (t === 97 ? 97.1 : t)))
    expect(localAlign(exit(a), entry(B120), TRADE)).toEqual({ kind: 'cut', reason: 'unsteady' })
  })

  it('a saída vai para o ponto da grade local, mas nunca para depois do ponto de hoje: volta um compasso', () => {
    // A com as batidas 20 ms depois (0,52 + 0,5·n): a saída de 112 s iria para 112,02 s.
    const shifted = inFours(run(0.52, 119.52, 0.5))
    expect(localAlign(exit(shifted, { exitAt: 112 }), entry(B120), { ...TRADE, crossfade: 6 })).toMatchObject({ exitAt: expect.closeTo(110.02, 4) })
    expect(localAlign(exit(shifted), entry(B120), TRADE)).toMatchObject({ exitAt: expect.closeTo(96.52, 4) })
  })
})

describe('localAlign: velocidade pelos períodos locais (k · período de B / período de A)', () => {
  const rateFor = (a: AnalyzedRhythm, b: AnalyzedRhythm, octave = 1) => localAlign(exit(a), entry(b), { ...TRADE, octave })

  it('B a 125 BPM contra A a 120: a próxima a 0,96', () => {
    expect(rateFor(A120, track(0.48))).toMatchObject({ kind: 'beat', rate: expect.closeTo(0.96, 6) })
  })

  it('oitavas: B a 62,5 com k = ½ toca a 0,96; A a 60 e B a 115,4 com k = 2, a 1,04', () => {
    expect(rateFor(A120, track(0.96), 0.5)).toMatchObject({ kind: 'beat', rate: expect.closeTo(0.96, 6) })
    const a60 = track(1)
    expect(localAlign(exit(a60, { barSeconds: 4 }), entry(track(0.52)), { ...TRADE, octave: 2 })).toMatchObject({ kind: 'beat', rate: expect.closeTo(1.04, 6) })
  })

  it('as batidas se afastam até 30 ms no fim da troca: velocidade normal', () => {
    // 120 → 120,2 BPM: 0,17% em 8 s são 13 ms.
    expect(rateFor(A120, inFours(run(0.5, 119.5, 60 / 120.2)))).toMatchObject({ kind: 'beat', rate: 1 })
  })

  it('andamentos locais mais de 8% longe: corte, andamentos diferentes', () => {
    expect(rateFor(A120, track(0.56))).toEqual({ kind: 'cut', reason: 'tempo' })
  })
})
