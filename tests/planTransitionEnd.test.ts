import { describe, expect, it } from 'vitest'
import type { FollowPlan } from '../src/audio/followPlan'
import type { TransitionSide } from '../src/audio/transition/planTransition'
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

// O planejador inteiro com a troca no fim: a atual vai quase até o fim (o tempo forte de saída D fica no
// último compasso antes do ponto de hoje, fim − N s), a próxima entra do começo dela (o primeiro tempo forte
// dela, d1, cai em D) e o corte acaba no tempo forte. Faixas de 120 s; com N = 8 s, o ponto de hoje fica em
// 112 s e, com A a 120 BPM em 4/4 (tempos fortes em 0,5 + 2n s), D = 110,5 s.

const TODAY = DURATION - N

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

  it('na batida, a troca acaba num tempo forte de A, com o maior número de compassos que cabe em N', () => {
    // B toca de 0 s (o começo musical) e o tempo forte dela vem em 0,5 s: 0,5 s antes de D e 3 compassos
    // depois (6,5 s ≤ N; 4 compassos passariam de N), de 110 a 116,5 s.
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match', rate: 1 })
    expect(plan).toMatchObject({ startAt: 0, exitAt: expect.closeTo(110, 6), crossfade: expect.closeTo(6.5, 6) })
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
    // grade. A troca na batida iria de 110 a 116,5 s, passando pelo trecho que freia: em vez de um corte seco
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
    expect(p.exitAt).toBeCloseTo(110.5 - 0.5 / p.rate, 6)
    expect(Math.abs(landing(p, 1.5) - 110.5)).toBeLessThanOrEqual(0.005)
  })

  it('B a 125 acompanhando A a 120 (velocidade 0,96): o tempo forte dela (1,48 s) também cai em D', () => {
    const { plan, summary } = planChecked(rock('a', 120), pickup(125))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match', rate: expect.closeTo(0.96, 6) })
    const p = required(plan)
    expect(p.startAt).toBeCloseTo(1, 6)
    expect(p.exitAt).toBeCloseTo(110.5 - 0.48 / 0.96, 4)
    expect(Math.abs(landing(p, 1.48) - 110.5)).toBeLessThanOrEqual(0.005)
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

  it('B com o primeiro tempo forte depois do primeiro compasso: na frase, do começo dela', () => {
    // 120 em 4 desde 0,5 s, mas o modelo só marca tempos fortes a partir de 2,5 s: nenhum no primeiro compasso (0 a 2 s).
    const steady = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: DURATION - 0.5 })
    const b = side('b', { ...steady, downbeats: steady.downbeats.filter((t) => t >= 2.5) }, waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan?.startAt).toBe(0)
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

  it('corte com B começando no Trim In em cima do tempo forte: a entrada não fica antes dele, e a saída acompanha', () => {
    // B a 96 BPM (tempos fortes a cada 2,5 s, um em 10,5 s) contra A a 120: corte, andamentos diferentes.
    const cases: [number, number][] = [
      [10.5, 110.5],
      [10.45, 110.45],
    ]
    for (const [trimIn, exitAt] of cases) {
      const b = rock('b', 96, 4, STEADY, { regionStart: trimIn, trimmedIn: true })
      const { plan, summary } = planChecked(rock('a', 120), b)
      expect(summary).toMatchObject({ kind: 'cut', reason: 'tempo' })
      expect(plan).toMatchObject({ startAt: trimIn, exitAt: expect.closeTo(exitAt, 4), crossfade: 0.08 })
    }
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
