import { describe, expect, it } from 'vitest'
import type { FollowPlan } from '../src/audio/followPlan'
import { finish, type PlanSummary } from '../src/audio/transition/planTransition'
import { describePlan } from '../src/audio/transition/smartFollowText'
import { RHYTHM_VERSION, type AnalyzedRhythm } from '../src/domain/rhythm'
import { DURATION, STEADY, planChecked, rock, side } from './planFixtures'
import { gridRhythm, waveformOf } from './rhythmFixtures'

// Troca "Na batida" com a velocidade e a fase pelo trecho da troca (src/audio/transition/localAlign.ts),
// pelo planejador inteiro. Batidas sintéticas em múltiplos de 20 ms, como o modelo marca.

const q = (t: number): number => Math.round(t / 0.02) * 0.02

/** Batidas a cada `period` de `from` até `to` (inclusive). */
function run(from: number, to: number, period: number): number[] {
  const beats: number[] = []
  for (let k = 0; from + k * period <= to + 1e-9; k++) beats.push(from + k * period)
  return beats
}

function rhythmOf(beats: number[], downbeats: number[]): AnalyzedRhythm {
  return {
    status: 'analyzed',
    version: RHYTHM_VERSION,
    beats: Float32Array.from(beats.map(q)),
    downbeats: Float32Array.from(downbeats.map(q)),
    strength: new Uint8Array(beats.length).fill(200),
  }
}

const track = (cueId: string, rhythm: AnalyzedRhythm) => side(cueId, rhythm, waveformOf(DURATION, STEADY))

/** A batida de B mais perto de cada batida de A na troca, levada para B pelo plano: a diferença (s). */
function offsets(a: AnalyzedRhythm, b: AnalyzedRhythm, plan: FollowPlan): number[] {
  const result: number[] = []
  for (const t of a.beats) {
    if (t < plan.exitAt - 0.01 || t > plan.exitAt + plan.crossfade) continue
    const at = plan.startAt + (t - plan.exitAt) * plan.rate
    const nearest = b.beats.reduce((best, u) => (Math.abs(u - at) < Math.abs(best - at) ? u : best), Infinity)
    result.push(nearest - at)
  }
  return result
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** Groove a 140 BPM de 5,5 s até o fim, tempo forte a cada 4, depois de uma introdução esparsa e uma pausa. */
function sparseIntro(intro: number[], introDownbeats: number[]): AnalyzedRhythm {
  const groove = run(5.5, DURATION - 0.5, 60 / 140)
  return rhythmOf([...intro, ...groove], [...introDownbeats, ...groove.filter((_, i) => i % 4 === 0)])
}

const A140 = gridRhythm({ bpm: 140, beatsPerBar: 4, from: 0.5, to: DURATION - 0.5, quantize: true })

describe('planTransition: entrada de B no primeiro tempo forte firme', () => {
  it('introdução esparsa e pausa (0,5; 0,9; 1,8; 2,6; groove de 5,5 s): entra no tempo forte de 5,5 s, na grade local', () => {
    const b = sparseIntro([0.5, 0.9, 1.8, 2.6], [0.5])
    const { plan, summary } = planChecked(track('a', A140), track('b', b))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    // A grade da janela (puxada pela introdução) punha a entrada 23 ms depois do tempo forte.
    expect(Math.abs((plan?.startAt ?? 0) - 5.5)).toBeLessThanOrEqual(0.005)
  })

  it('introdução a até 40 ms da grade da janela: o trecho do tempo forte dela passa pela pausa, e a entrada pula para 5,5 s', () => {
    // A janela aceita a introdução (a entrada pela janela seria o tempo forte de 2,08 s), mas o trecho
    // de troca que começa nele tem a pausa de 2,96 s (6,9 tempos).
    const b = sparseIntro([0.8, 1.2, 2.08, 2.54], [2.08])
    const { plan, summary } = planChecked(track('a', A140), track('b', b))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(Math.abs((plan?.startAt ?? 0) - 5.5)).toBeLessThanOrEqual(0.005)
  })

  it('nenhum tempo forte com trecho firme: corte na batida, com a saída e a entrada pelas janelas', () => {
    // B a 120 BPM com uma parada de 2 s (6 a 8 s): os trechos dos tempos fortes de 0,5, 2,5 e 4,5 s passam por ela.
    const keep = (t: number): boolean => t < 6.2 || t > 7.8
    const b = rhythmOf(run(0.5, DURATION - 0.5, 0.5).filter(keep), run(0.5, DURATION - 0.5, 2).filter(keep))
    const { plan, summary } = planChecked(rock('a', 120), track('b', b))
    expect(summary).toMatchObject({ kind: 'cut', reason: 'unsteady', rate: 1 })
    expect(plan).toMatchObject({ exitAt: expect.closeTo(96.5, 6), startAt: expect.closeTo(0.5, 6), crossfade: 0.5 })
    expect(describePlan(summary)).toBe('Corte na batida (sem trecho de batida firme para a troca longa), começa ~24 s antes do fim.')
  })
})

describe('planTransition: saída de A no trecho firme', () => {
  it('A que freia no fim da troca: a troca encurta para compassos inteiros antes do trecho que freia, ainda na batida', () => {
    // A 120 BPM: de 102,5 s em diante o modelo marca as batidas cada vez mais atrasadas (20, 60, 120 e
    // 200 ms), pula a de 104,5 s e volta à grade em 105 s.
    const late = new Map([[102.5, 102.52], [103, 103.06], [103.5, 103.62], [104, 104.2]])
    const shift = (times: number[]): number[] => times.filter((t) => t !== 104.5).map((t) => late.get(t) ?? t)
    const a = rhythmOf(shift(run(0.5, DURATION - 0.5, 0.5)), shift(run(0.5, DURATION - 0.5, 2)))
    const { plan, summary } = planChecked(track('a', a), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.exitAt).toBeCloseTo(96.5, 3)
    // 3 compassos de 2 s: acaba antes da batida de 103,06 s, a primeira a mais de 40 ms da grade.
    expect(plan?.crossfade).toBeCloseTo(6, 3)
  })
})

describe('planTransition: velocidade e fase pelo trecho da troca', () => {
  // A a 130,4 BPM (0,46 s, batidas em múltiplos exatos de 20 ms); B a 133 BPM nos primeiros 8 s e 136 depois.
  // Pela janela de 20 s, B tem ≈ 135 BPM e a velocidade seria 0,965.
  const PERIOD_A = 0.46
  const a = rhythmOf(run(0.5, DURATION - 0.5, PERIOD_A), run(0.5, DURATION - 0.5, 4 * PERIOD_A))
  const slow = run(0.5, 8, 60 / 133)
  const fast = run((slow[slow.length - 1] ?? 0) + 60 / 136, DURATION - 0.5, 60 / 136)
  const bBeats = [...slow, ...fast]
  const b = rhythmOf(bBeats, bBeats.filter((_, i) => i % 4 === 0))
  const planned = () => planChecked(track('a', a), track('b', b), 6)

  it('a velocidade vem do período local de B (133 BPM)', () => {
    const { plan, summary } = planned()
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(Math.abs((plan?.rate ?? 0) - 60 / 133 / PERIOD_A)).toBeLessThan(0.002)
  })

  it('as batidas de A levadas para B pelo plano caem a até 15 ms das de B, com mediana até 5 ms', () => {
    const { plan } = planned()
    if (!plan) throw new Error('sem plano')
    const found = offsets(a, b, plan)
    expect(found.length).toBeGreaterThanOrEqual(12)
    expect(Math.max(...found.map(Math.abs))).toBeLessThanOrEqual(0.015)
    expect(Math.abs(median(found))).toBeLessThanOrEqual(0.005)
  })
})

describe('planTransition: troca de um compasso lento (todo trecho local com ao menos 8 batidas)', () => {
  const steady = (cueId: string, bpm: number, beatsPerBar = 4) =>
    track(cueId, gridRhythm({ bpm, beatsPerBar, from: 0.5, to: DURATION - 0.5, quantize: true }))

  it('60 BPM em 4/4 dos dois lados e N = 6: um compasso de 4 s, na batida com o ajuste local', () => {
    const { plan, summary } = planChecked(steady('a', 60), steady('b', 60), 6)
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.crossfade).toBeCloseTo(4, 2)
  })

  it('outros compassos lentos e N curtos: na batida, mesmo com poucas batidas na troca', () => {
    // [BPM de A, BPM de B, tempos por compasso, N]; a troca é 1 compasso de A.
    const cases: [number, number, number, number][] = [
      [70, 70, 4, 6],
      [100, 100, 4, 3],
      [90, 90, 3, 3],
      // A a 52 (compasso de 4,6 s) e B no dobro: só o trecho de A tinha menos de 6 batidas.
      [52, 104, 4, 6],
    ]
    for (const [bpmA, bpmB, beatsPerBar, n] of cases) {
      const { plan, summary } = planChecked(steady('a', bpmA, beatsPerBar), steady('b', bpmB, beatsPerBar), n)
      expect(summary, `${bpmA} → ${bpmB} em ${beatsPerBar}, N = ${n}`).toMatchObject({ kind: 'beat', reason: 'match' })
      expect(plan?.crossfade).toBeCloseTo((beatsPerBar * 60) / bpmA, 2)
    }
  })
})

describe('planTransition: balada com batida medida com ruído', () => {
  /** PRNG determinístico (mulberry32) e ruído gaussiano (Box-Muller) sobre ele. */
  function gaussian(seed: number): () => number {
    let a = seed >>> 0
    const next = (): number => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    return () => Math.sqrt(-2 * Math.log(Math.max(1e-12, next()))) * Math.cos(2 * Math.PI * next())
  }

  /** 60 BPM em 4/4, cada batida medida com ruído de 20 ms (desvio-padrão) e marcada no quadro de 20 ms. */
  function ballad(seed: number): AnalyzedRhythm {
    const noise = gaussian(seed)
    const beats = run(0.5, DURATION - 0.5, 1).map((t) => t + 0.02 * noise())
    return rhythmOf(beats, beats.filter((_, i) => i % 4 === 0))
  }

  it('60 BPM com ruído de 20 ms: na batida com N = 6, 8 e 12 (uma batida entre 40 e 70 ms da grade passa)', () => {
    // Com estas sementes, cada trecho de entrada nos 8 s do começo de B tem uma batida a mais de 40 ms da grade
    // local: com 40 ms para todas, nenhum tempo forte servia e a troca virava corte de 0,75 s.
    for (const n of [6, 8, 12]) {
      expect(planChecked(track('a', ballad(6)), track('b', ballad(106)), n).summary, `N = ${n}`).toMatchObject({ kind: 'beat', reason: 'match' })
    }
  })
})

describe('finish: as invariantes do plano', () => {
  const a = rock('a', 120)
  const b = rock('b', 120)
  const plan: FollowPlan = { kind: 'beat', exitAt: 96.5, crossfade: 8, startAt: 0.5, preroll: 2, rate: 1, nextCueId: 'b' }
  const plainShort: PlanSummary = { kind: 'plain', reason: 'short', bpmA: 120, bpmB: 120, secondsBeforeEnd: null, rate: 1 }

  it('recusa (emenda comum) uma velocidade NaN, infinita, zero ou negativa', () => {
    expect(finish(a, b, 112, plan, 'match', 120, 120).plan).toEqual(plan)
    for (const rate of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      expect(finish(a, b, 112, { ...plan, rate }, 'match', 120, 120)).toEqual({ plan: null, summary: plainShort })
    }
  })

  it('recusa a próxima que não dura a troca na velocidade dela', () => {
    // B acaba em 9 s: a 1, ela toca de 0,5 a 8,5 s; a 1,08, precisaria ir até 9,14 s.
    const shortB = { ...b, regionEnd: 9 }
    expect(finish(a, shortB, 112, plan, 'match', 120, 120).plan).toEqual(plan)
    expect(finish(a, shortB, 112, { ...plan, rate: 1.08 }, 'match', 120, 120)).toEqual({ plan: null, summary: plainShort })
  })
})
