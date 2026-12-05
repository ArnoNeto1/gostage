import { describe, expect, it } from 'vitest'
import type { FollowPlan } from '../src/audio/followPlan'
import { finish, type PlanSummary } from '../src/audio/transition/planTransition'
import { describePlan } from '../src/audio/transition/smartFollowText'
import { RHYTHM_VERSION, type AnalyzedRhythm } from '../src/domain/rhythm'
import { DURATION, STEADY, planChecked, rock, side } from './planFixtures'
import { gridRhythm, waveformOf } from './rhythmFixtures'

// A troca alinhada com os pontos e a velocidade pelos trechos dela (src/audio/transition/localAlign.ts), pelo
// planejador inteiro. Batidas sintéticas em múltiplos de 20 ms, como o modelo marca.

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

/**
 * A batida de B mais perto de cada batida de A na troca, levada para B pelo plano: a diferença (s). Só as
 * que caem depois da primeira batida de B (antes dela, na anacruse, B ainda não tem batida).
 */
function offsets(a: AnalyzedRhythm, b: AnalyzedRhythm, plan: FollowPlan): number[] {
  const result: number[] = []
  for (const t of a.beats) {
    if (t < plan.exitAt - 0.01 || t > plan.exitAt + plan.crossfade) continue
    const at = plan.startAt + (t - plan.exitAt) * plan.rate
    if (at < (b.beats[0] ?? 0) - 0.05) continue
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

describe('planTransition: o trecho de B na troca, do começo dela', () => {
  it('introdução esparsa e pausa antes do groove de 5,5 s: na frase, do começo dela (sem pular para o groove)', () => {
    // Com o tempo forte da introdução longe da grade do groove (0,5 s) ou a até 40 ms dela (2,08 s): o trecho de
    // B na troca passa pela introdução e pela pausa.
    for (const b of [sparseIntro([0.5, 0.9, 1.8, 2.6], [0.5]), sparseIntro([0.8, 1.2, 2.08, 2.54], [2.08])]) {
      const { plan, summary } = planChecked(track('a', A140), track('b', b))
      expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
      expect(plan?.startAt).toBe(0)
    }
  })

  it('parada no trecho da troca em B: na frase, a próxima sem batida clara', () => {
    // B a 120 BPM com uma parada de 2 s (6 a 8 s): o trecho de B na troca vai do começo até 6,5 + 4 s.
    const keep = (t: number): boolean => t < 6.2 || t > 7.8
    const b = rhythmOf(run(0.5, DURATION - 0.5, 0.5).filter(keep), run(0.5, DURATION - 0.5, 2).filter(keep))
    const { plan, summary } = planChecked(rock('a', 120), track('b', b))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b', rate: 1 })
    expect(plan).toMatchObject({ exitAt: expect.closeTo(110.5, 6), startAt: 0 })
    expect(describePlan(summary)).toBe('Suave na frase: a próxima não tem batida clara, começa ~10 s antes do fim.')
  })
})

describe('planTransition: o trecho de A na troca', () => {
  it('A que freia dentro da troca: sem o encurtamento e sem corte seco, troca suave no fim', () => {
    // A 120 BPM: de 113,5 s em diante o modelo marca as batidas cada vez mais atrasadas (20, 60, 120 e 200 ms),
    // pula a de 115,5 s e volta à grade em 116 s. A troca na batida iria de 110 a 116,5 s.
    const late = new Map([[113.5, 113.52], [114, 114.06], [114.5, 114.62], [115, 115.2]])
    const shift = (times: number[]): number[] => times.filter((t) => t !== 115.5).map((t) => late.get(t) ?? t)
    const a = rhythmOf(shift(run(0.5, DURATION - 0.5, 0.5)), shift(run(0.5, DURATION - 0.5, 2)))
    const { plan, summary } = planChecked(track('a', a), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a', rate: 1 })
    expect(plan).toMatchObject({ exitAt: expect.closeTo(110.5, 6), startAt: 0, preroll: 0 })
    expect(describePlan(summary)).toBe('Suave na frase: esta música não tem batida clara, começa ~10 s antes do fim.')
  })
})

describe('planTransition: velocidade e fase pelo trecho da troca', () => {
  // A a 130,4 BPM (0,46 s, batidas em múltiplos exatos de 20 ms); B a 133 BPM nos primeiros 12 s e 136 depois.
  // Pela janela de 20 s, B tem ≈ 134 BPM e a velocidade seria 0,972.
  const PERIOD_A = 0.46
  const a = rhythmOf(run(0.5, DURATION - 0.5, PERIOD_A), run(0.5, DURATION - 0.5, 4 * PERIOD_A))
  const slow = run(0.5, 12, 60 / 133)
  const fast = run((slow[slow.length - 1] ?? 0) + 60 / 136, DURATION - 0.5, 60 / 136)
  const bBeats = [...slow, ...fast]
  const b = rhythmOf(bBeats, bBeats.filter((_, i) => i % 4 === 0))
  const planned = () => planChecked(track('a', a), track('b', b))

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
  // Batidas desde 0 s: B começa no primeiro tempo forte dela, sem anacruse, e a troca dura compassos inteiros de A.
  const steady = (cueId: string, bpm: number, beatsPerBar = 4) =>
    track(cueId, gridRhythm({ bpm, beatsPerBar, from: 0, to: DURATION - 0.5, quantize: true }))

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
    // Com estas sementes, o trecho de B na troca (do começo dela) tem uma batida a mais de 40 ms da grade local:
    // com 40 ms para todas, ele não seria firme e a troca viraria frase.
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
  /** Ponto de hoje em 112 s e fim de A (fim musical) em 120 s. */
  const LIMITS = { todayPoint: 112, endA: 120 }

  it('recusa (emenda comum) uma velocidade NaN, infinita, zero ou negativa', () => {
    expect(finish(a, b, LIMITS, plan, 'match', 120, 120).plan).toEqual(plan)
    for (const rate of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      expect(finish(a, b, LIMITS, { ...plan, rate }, 'match', 120, 120)).toEqual({ plan: null, summary: plainShort })
    }
  })

  it('recusa a próxima que não dura a troca na velocidade dela', () => {
    // B acaba em 9 s: a 1, ela toca de 0,5 a 8,5 s; a 1,08, precisaria ir até 9,14 s.
    const shortB = { ...b, regionEnd: 9 }
    expect(finish(a, shortB, LIMITS, plan, 'match', 120, 120).plan).toEqual(plan)
    expect(finish(a, shortB, LIMITS, { ...plan, rate: 1.08 }, 'match', 120, 120)).toEqual({ plan: null, summary: plainShort })
  })
})
