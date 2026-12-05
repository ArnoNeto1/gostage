import { describe, expect, it } from 'vitest'
import type { FollowPlan } from '../src/audio/followPlan'
import type { TransitionSide } from '../src/audio/transition/planTransition'
import { describePlan } from '../src/audio/transition/smartFollowText'
import {
  DURATION,
  N,
  STEADY,
  expectWithin,
  piano,
  planChecked,
  rhythmOf,
  rock,
  rockOnDownbeat,
  side,
  silentUntil,
} from './planFixtures'
import { gridRhythm, waveformOf, type LevelSegment } from './rhythmFixtures'

// O planejador inteiro com a troca no fim: a atual vai quase até o fim (a troca começa no último compasso
// antes do ponto de hoje, fim − N s), a próxima entra do começo dela (o primeiro tempo forte dela, d1, cai no
// tempo forte de saída D de A) e o corte acaba no tempo forte. Faixas de 120 s; com N = 8 s, o ponto de hoje
// fica em 112 s. Com A a 120 BPM em 4/4 (tempos fortes em 0,5 + 2n s): no corte, e na batida sem anacruse,
// D = 110,5 s; na batida com 0,5 s de anacruse de B, D = 112,5 s e a troca começa no ponto de hoje.

const TODAY = DURATION - N
/** A troca do corte com B presa no Trim In nunca fica mais curta que isto (s). */
const MICRO_FADE = 0.02

/** Batidas a cada `period` s de `from` até 0,5 s antes do fim da faixa. */
function run(from: number, period: number): number[] {
  const beats: number[] = []
  for (let k = 0; from + k * period <= DURATION - 0.5 + 1e-9; k++) beats.push(from + k * period)
  return beats
}

/** Onde A está quando B chega ao tempo forte `d1` dela, pelo plano (B toca em `startAt + (posA − exitAt)·rate`). */
const landing = (plan: FollowPlan, d1: number): number => plan.exitAt + (d1 - plan.startAt) / plan.rate

function required(plan: FollowPlan | null): FollowPlan {
  if (!plan) throw new Error('sem plano')
  return plan
}

describe('planTransition: a atual vai quase até o fim', () => {
  it('A a 120 em 4 e N = 6: na batida e no corte, D fica no último compasso antes do ponto de hoje', () => {
    // A de 118 s: ponto de hoje em 112 s, D = 110,5 s (antes, o fim de frase do compasso 48, 96,5 s). B começa
    // no tempo forte dela (0,5 s), sem anacruse: a troca começa em D.
    const n = 6
    const a = side('a', gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 117.5 }), waveformOf(118, STEADY))
    const cases: [TransitionSide, string][] = [[rockOnDownbeat('b', 120), 'beat'], [rockOnDownbeat('b', 90, 3), 'cut']]
    for (const [b, kind] of cases) {
      const { plan, summary } = planChecked(a, b, n)
      expect(summary.kind).toBe(kind)
      const D = landing(required(plan), 0.5)
      expectWithin(D, 118 - n - 2, 118 - n)
      expect(D).toBeCloseTo(110.5, 6)
      expect(summary.secondsBeforeEnd).toBeLessThanOrEqual(n + 2)
    }
  })

  it('na batida, a troca começa no último compasso antes do ponto de hoje e acaba num tempo forte de A', () => {
    // B toca de 0 s (o começo musical) e o tempo forte dela vem em 0,5 s. D = 112,5 s, o último tempo forte cuja
    // saída (0,5 s antes) não passa do ponto de hoje: de 112 a 118,5 s, 3 compassos depois de D (4 passariam de N).
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match', rate: 1 })
    expect(plan).toMatchObject({ startAt: 0, exitAt: expect.closeTo(112, 6), crossfade: expect.closeTo(6.5, 6) })
  })

  it('música lenta com anacruse longa: a saída fica no último compasso antes do ponto de hoje', () => {
    // A e B a 55 BPM em 4/4 (compasso de 4,36 s); B começa em 0,5 s, 3 tempos (3,27 s) antes do primeiro tempo
    // forte dela. Com D no ponto de hoje ou antes, a troca começaria em 106,3 s, mais de um compasso antes dele.
    const period = 60 / 55
    const beats = run(0.5, period)
    const b = side('b', rhythmOf(beats, beats.filter((_, i) => i % 4 === 3)), waveformOf(DURATION, silentUntil(0.5)))
    const { plan, summary } = planChecked(rock('a', 55), b)
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    const p = required(plan)
    expectWithin(p.exitAt, TODAY - 4 * period, TODAY)
    // O tempo forte de B cai num tempo forte de A (0,5 + 4,36n s), e a troca acaba noutro, antes do fim.
    const offBar = (t: number): number => Math.abs((((t - 0.5) / (4 * period)) % 1 + 1.5) % 1 - 0.5) * 4 * period
    expect(offBar(landing(p, beats[3] ?? 0))).toBeLessThanOrEqual(0.005)
    expect(offBar(p.exitAt + p.crossfade)).toBeLessThanOrEqual(0.005)
    expect(p.exitAt + p.crossfade).toBeLessThanOrEqual(DURATION)
  })

  it('"começa ~N s antes do fim" conta do fim musical, sem a cauda em silêncio', () => {
    // A música acaba em 110 s (silêncio até 120 s): ponto de hoje em 102 s e a troca começa nele.
    const a = rock('a', 120, 4, [{ to: 110, db: -12 }, { to: DURATION, db: -70 }])
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(plan?.exitAt).toBeCloseTo(102, 6)
    expect(summary.secondsBeforeEnd).toBeCloseTo(8, 6)
    expect(describePlan(summary)).toBe('Na batida: 120 → 120 BPM, começa ~8 s antes do fim.')
  })

  it('A com o último compasso fora da grade: na frase, como se A não tivesse batida clara', () => {
    // As batidas de 108 e 109 s marcadas 100 ms depois: o trecho do tempo forte de 110,5 s não é firme.
    const beats = run(0.5, 0.5).map((t) => (t === 108 || t === 109 ? t + 0.1 : t))
    const a = side('a', rhythmOf(beats, run(0.5, 2)), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
    expectWithin(plan?.exitAt, TODAY - 2, TODAY)
  })

  it('A que freia nos últimos 6 s (ritardando) e B firme no mesmo andamento: troca suave no fim, B do começo', () => {
    // A a 120 BPM até 114 s; daí cada intervalo cresce 20 ms (0,52; 0,54…), e 115,06 s já fica 60 ms depois da
    // grade. A troca na batida iria de 112 a 118,5 s, passando pelo trecho que freia: em vez de um corte seco
    // 6 s antes do fim, a troca suave do fim, com B do começo e na velocidade normal.
    const beats = run(0.5, 0.5).filter((t) => t <= 114)
    for (let gap = 0.52; (beats[beats.length - 1] ?? 0) + gap <= DURATION - 0.5; gap += 0.02) beats.push((beats[beats.length - 1] ?? 0) + gap)
    const a = side('a', rhythmOf(beats, beats.filter((_, i) => i % 4 === 0)), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a', rate: 1 })
    expect(plan?.startAt).toBe(0)
    expectWithin(plan?.exitAt, TODAY - 2, TODAY)
  })
})

describe('planTransition: a próxima entra do começo dela', () => {
  /** B a `bpm` em 4 que começa (depois do silêncio) em 1,0 s, com uma batida antes do primeiro tempo forte. */
  function pickup(bpm: number): TransitionSide {
    const beats = run(1, 60 / bpm)
    return side('b', rhythmOf(beats, beats.filter((_, i) => i % 4 === 1)), waveformOf(DURATION, silentUntil(1)))
  }

  it('na batida, B toca de 1,0 s e o tempo forte dela (1,5 s) cai em D', () => {
    const { plan, summary } = planChecked(rock('a', 120), pickup(120))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    const p = required(plan)
    expect(p.startAt).toBeCloseTo(1, 6)
    expect(p.exitAt).toBeCloseTo(112.5 - 0.5 / p.rate, 6)
    expect(Math.abs(landing(p, 1.5) - 112.5)).toBeLessThanOrEqual(0.005)
  })

  it('B a 125 acompanhando A a 120 (velocidade 0,96): o tempo forte dela (1,48 s) também cai em D', () => {
    const { plan, summary } = planChecked(rock('a', 120), pickup(125))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match', rate: expect.closeTo(0.96, 6) })
    const p = required(plan)
    expect(p.startAt).toBeCloseTo(1, 6)
    expect(p.exitAt).toBeCloseTo(112.5 - 0.48 / 0.96, 4)
    expect(Math.abs(landing(p, 1.48) - 112.5)).toBeLessThanOrEqual(0.005)
  })

  it('tempo forte de B marcado 20 ms antes do começo musical: na batida, a troca começa em D; no corte, B entra antes do começo', () => {
    // B começa em 0,5 s (depois do silêncio), e o modelo marca as batidas dela 20 ms antes do som (0,48 + n·período).
    const early = (period: number, beatsPerBar: number): TransitionSide => {
      const beats = run(0.48, period)
      return side('b', rhythmOf(beats, beats.filter((_, i) => i % beatsPerBar === 0)), waveformOf(DURATION, silentUntil(0.5)))
    }
    const beat = planChecked(rock('a', 120), early(0.5, 4))
    expect(beat.summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(beat.plan).toMatchObject({ startAt: 0.5, exitAt: expect.closeTo(110.5, 3) })
    // B a 96 BPM contra A a 120: corte; B entra 0,08 s antes do começo dela, e a troca acaba em D.
    const cut = planChecked(rock('a', 120), early(0.625, 4))
    expect(cut.summary).toMatchObject({ kind: 'cut', reason: 'tempo' })
    expect(cut.plan).toMatchObject({ startAt: expect.closeTo(0.42, 3), crossfade: 0.08, exitAt: expect.closeTo(110.42, 3) })
  })

  it('anacruse de 2 tempos e compasso de 2 tempos (marca 10 ms depois do primeiro compasso): na batida, do começo dela', () => {
    // B começa em 4,35 s com batida firme de 0,595 s; o modelo marca o primeiro tempo forte dois tempos depois,
    // 10 ms além do primeiro compasso (5,55 s), e o compasso medido tem 2 tempos. A no mesmo andamento, em 4/4.
    const period = 0.595
    const beats = run(4.35, period).map((t, i) => (i === 2 ? t + 0.01 : t))
    const b = side('b', rhythmOf(beats, beats.filter((_, i) => i >= 2 && i % 2 === 0)), waveformOf(DURATION, silentUntil(4.35)))
    const { plan, summary } = planChecked(rock('a', 60 / period), b)
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    const p = required(plan)
    expect(p.startAt).toBeCloseTo(4.35, 6)
    expectWithin(p.exitAt, TODAY - 4 * period, TODAY)
    // O tempo forte de B (5,55 s) cai num tempo forte de A (0,5 + 2,38n s).
    const offBar = Math.abs((((landing(p, 5.55) - 0.5) / (4 * period)) % 1 + 1.5) % 1 - 0.5) * 4 * period
    expect(offBar).toBeLessThanOrEqual(0.015)
  })

  it('B com introdução sem batida (rubato nos primeiros 6 s): na frase, do começo dela, saindo perto do fim', () => {
    // O modelo marca um tempo forte em 0 s, na fase do groove que entra em 6 s; o trecho de B na troca passa
    // pela introdução. Antes, a entrada pulava para o tempo forte de 6 s.
    const intro = [0, 0.7, 1.5, 1.9, 2.8, 3.3, 4.4, 5.2]
    const groove = run(6, 0.5)
    const b = side('b', rhythmOf([...intro, ...groove], [0, ...groove.filter((_, i) => i % 4 === 0)]), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b', rate: 1 })
    expect(plan?.startAt).toBe(0)
    expectWithin(plan?.exitAt, TODAY - 2, TODAY)
  })

  it('sem a marca do modelo no primeiro compasso de B: o ponto da grade na fase votada', () => {
    // 120 em 4 desde 0,5 s, mas o modelo só marca tempos fortes a partir de 2,5 s: pela grade e pela fase
    // votada, o primeiro tempo forte é 0,5 s, e ele cai em D (112,5 s).
    const steady = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: DURATION - 0.5 })
    const b = side('b', { ...steady, downbeats: steady.downbeats.filter((t) => t >= 2.5) }, waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    const p = required(plan)
    expect(p.startAt).toBe(0)
    expect(Math.abs(landing(p, 0.5) - 112.5)).toBeLessThanOrEqual(0.005)
  })
})

describe('planTransition: corte que acaba no tempo forte', () => {
  it('A a 100 e B a 131: corte de 0,08 s, de D − 0,08 a D, com B entrando 0,08 s antes do tempo forte dela', () => {
    // D = 110,9 s (o tempo forte de A no último compasso antes de 112 s), d1 = 0,5 s.
    const { plan, summary } = planChecked(rock('a', 100), rock('b', 131))
    expect(summary).toMatchObject({ kind: 'cut', reason: 'tempo', rate: 1 })
    const p = required(plan)
    expect(p).toMatchObject({ crossfade: 0.08, exitAt: expect.closeTo(110.9 - 0.08, 4), startAt: expect.closeTo(0.5 - 0.08, 4) })
    // As rampas do motor começam em exitAt e duram 0,08 s: em D, A já saiu e B soa inteira, no tempo forte dela.
    expect(p.exitAt + p.crossfade).toBeCloseTo(110.9, 4)
    expect(landing(p, 0.5)).toBeCloseTo(110.9, 4)
  })

  it('corte com B começando no Trim In em cima do tempo forte: a troca encurta e as rampas ainda acabam em D', () => {
    // B a 96 BPM (tempos fortes a cada 2,5 s, um em 10,5 s) contra A a 120: corte, andamentos diferentes. Com o
    // Trim In no tempo forte, a troca fica no micro-fade; 50 ms antes dele, dura esses 50 ms.
    const cases: [number, number][] = [
      [10.5, MICRO_FADE],
      [10.45, 0.05],
    ]
    for (const [trimIn, crossfade] of cases) {
      const b = rock('b', 96, 4, STEADY, { regionStart: trimIn, trimmedIn: true })
      const p = required(planChecked(rock('a', 120), b).plan)
      expect(p).toMatchObject({ kind: 'cut', startAt: trimIn, crossfade: expect.closeTo(crossfade, 6) })
      expect(p.exitAt + p.crossfade).toBeCloseTo(110.5, 4)
    }
  })

  it('Trim In 10 ms depois da marca do tempo forte: no corte, B entra no Trim In (e não um compasso depois)', () => {
    const b = rock('b', 96, 4, STEADY, { regionStart: 10.51, trimmedIn: true })
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'cut', reason: 'tempo' })
    expect(plan).toMatchObject({ startAt: 10.51, crossfade: MICRO_FADE, exitAt: expect.closeTo(110.5 - MICRO_FADE, 4) })
  })
})

describe('planTransition: suave na frase, perto do fim', () => {
  it('rock → piano: no tempo forte de A mais perto do ponto de hoje, nos 2 s antes dele', () => {
    const { plan, summary } = planChecked(rock('a', 120), piano('b'))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan).toMatchObject({ exitAt: expect.closeTo(110.5, 6), startAt: 0, crossfade: N, preroll: 0, rate: 1 })
  })

  it('piano com um respiro nos 2 s antes do ponto de hoje: sai nele, e não num mais fundo e mais cedo', () => {
    const levels: LevelSegment[] = [
      { to: 100, db: -15 },
      { to: 100.5, db: -65 },
      { to: 110.8, db: -15 },
      { to: 111.3, db: -55 },
      { to: DURATION, db: -15 },
    ]
    const { plan, summary } = planChecked(piano('a', levels), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
    expectWithin(plan?.exitAt, 110.8, 111.3)
  })

  it('piano sem respiro perto do fim: sai no próprio ponto de hoje', () => {
    const { plan, summary } = planChecked(piano('a'), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
    expect(plan?.exitAt).toBe(TODAY)
  })
})
