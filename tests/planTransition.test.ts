import { describe, expect, it } from 'vitest'
import { PREROLL_SECONDS } from '../src/audio/followPlan'
import type { TransitionSide } from '../src/audio/transition/planTransition'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import type { AssetRhythm, AssetWaveform } from '../src/domain/types'
import {
  DURATION,
  N,
  STEADY,
  breaths,
  expectWithin,
  piano,
  planChecked,
  rhythmOf,
  rock,
  rockOnDownbeat,
  side,
  steadyBeats,
} from './planFixtures'
import { gridRhythm, waveformOf, type LevelSegment } from './rhythmFixtures'

// Faixas de 120 s. Com A a 120 BPM em 4/4 e N = 8 s, o ponto de hoje é 112 s. A próxima entra no começo
// musical (`rock`: 0 s, o primeiro tempo forte em 0,5 s): na batida, o tempo forte de saída D é 112,5 s e a
// troca começa 0,5 s antes, no ponto de hoje. `rockOnDownbeat` começa no tempo forte, sem anacruse: D é o de
// 110,5 s, como no corte, e a troca na batida dura compassos inteiros de A. As faixas comuns e a conferência
// das invariantes (`planChecked`) ficam em tests/planFixtures.ts; as regras da troca no fim, em
// tests/planTransitionEnd.test.ts.

const FAILED: AssetRhythm = { status: 'failed', version: RHYTHM_VERSION }
const SKIPPED: AssetRhythm = { status: 'skipped', version: RHYTHM_VERSION }

/** Respiro em 104 s, longe do fim (fora dos 2 s antes do ponto de hoje). */
const BREATH = breaths([104])
/** Respiro em 110,8 s, nos 2 s antes do ponto de hoje. */
const NEAR = breaths([110.8])

describe('planTransition: na batida', () => {
  it('120 → 120,5 BPM em 4/4: compassos inteiros até N, e a próxima acompanha o andamento', () => {
    const { plan, summary } = planChecked(rock('a', 120), rockOnDownbeat('b', 120.5))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(summary.bpmA).toBeCloseTo(120, 3)
    expect(summary.bpmB).toBeCloseTo(120.5, 3)
    // 0,42% de diferença: na velocidade normal, as batidas se afastariam 33 ms nos 4 compassos de 2 s (N).
    expect(plan?.crossfade).toBeCloseTo(8, 6)
    expect(plan?.rate).toBeCloseTo(120 / 120.5, 6)
    expect(summary.rate).toBe(plan?.rate)
  })

  it('120 → 120,2: as batidas se afastam menos de 30 ms até o fim da troca, e a próxima toca na velocidade normal', () => {
    const { plan, summary } = planChecked(rock('a', 120), rockOnDownbeat('b', 120.2))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match', rate: 1 })
    expect(plan).toMatchObject({ rate: 1 })
    expect(plan?.crossfade).toBeCloseTo(8, 6)
  })

  it('B toca do começo dela, e o primeiro tempo forte dela (0,5 s) cai no tempo forte de saída de A (112,5 s)', () => {
    const { plan } = planChecked(rock('a', 120), rock('b', 120))
    expect(plan).toMatchObject({ startAt: 0, exitAt: expect.closeTo(112, 6), preroll: PREROLL_SECONDS })
  })

  it('120 → 120: N arredondado para baixo em compassos inteiros', () => {
    const cases: [number, number][] = [[9, 8], [8, 8], [3, 2]]
    for (const [n, crossfade] of cases) {
      const { plan, summary } = planChecked(rock('a', 120), rockOnDownbeat('b', 120), n)
      expect(summary.kind).toBe('beat')
      expect(plan?.crossfade).toBeCloseTo(crossfade, 6)
    }
  })

  it('120 → 60 (meio tempo) também é na batida', () => {
    const { plan, summary } = planChecked(rock('a', 120), rockOnDownbeat('b', 60))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.crossfade).toBeCloseTo(8, 6)
    expect(plan?.rate).toBe(1)
  })

  it('a grade nunca leva a saída para depois do ponto de hoje: volta um compasso', () => {
    // Grade a partir de 0,004 s; o modelo marcou o tempo forte de 112,004 s em 111,996 s, no último compasso
    // antes do ponto de hoje (112 s). Levado à grade local, ele passaria do ponto de hoje: D fica no tempo
    // forte anterior. B começa no tempo forte dela: a troca começa em D.
    const beats = Array.from({ length: 239 }, (_, k) => 0.004 + 0.5 * k).map((t) => (Math.abs(t - 112.004) < 1e-6 ? 111.996 : t))
    const a = side('a', rhythmOf(beats, beats.filter((_, k) => k % 4 === 0)), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(a, rockOnDownbeat('b', 120))
    expect(summary.kind).toBe('beat')
    expect(plan?.exitAt).toBeCloseTo(110.004, 2)
  })

  it('a grade nunca leva o tempo forte de B para antes do Trim In: sem anacruse, a troca começa em D', () => {
    // O modelo marcou o tempo forte de 10,5 s em 10,508 s, e o Trim In está em 10,505 s.
    const beats = Array.from({ length: 239 }, (_, k) => 0.5 + 0.5 * k).map((t) => (t === 10.5 ? 10.508 : t))
    const trimmed = { regionStart: 10.505, trimmedIn: true }
    const b = side('b', rhythmOf(beats, beats.filter((_, k) => k % 4 === 0)), waveformOf(DURATION, STEADY), trimmed)
    expect(planChecked(rock('a', 120), b).plan).toMatchObject({ startAt: 10.505, exitAt: expect.closeTo(110.5, 2) })
  })

  it('sem a marca do modelo nos últimos compassos de A: na batida, pelo ponto da grade na fase votada', () => {
    // O modelo não marcou tempos fortes de 95 a 113 s; pela grade e pela fase votada, D = 112,5 s. Antes, sem
    // marca no último compasso, a troca ia para a frase ("esta música não tem batida clara").
    const steady = steadyBeats(120)
    const downbeats = Float32Array.from([...steady.downbeats].filter((t) => t < 95 || t > 113))
    const a = side('a', { ...steady, downbeats }, waveformOf(DURATION, NEAR))
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan).toMatchObject({ startAt: 0, exitAt: expect.closeTo(112, 3) })
  })
})

describe('planTransition: final de A fora do trecho firme', () => {
  it('A com final mais lento: a troca fica no fim mesmo assim, suave (sem trecho firme para a troca na batida)', () => {
    const fast: number[] = []
    for (let k = 0; 0.5 + 0.5 * k < 110; k++) fast.push(0.5 + 0.5 * k)
    const slow: number[] = []
    for (let j = 0; 110 + 0.6 * j <= 120; j++) slow.push(110 + 0.6 * j)
    const beats = [...fast, ...slow].map((t) => Math.round(t / 0.02) * 0.02)
    const a = side('a', rhythmOf(beats, beats.filter((_, i) => i % 4 === 0)), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a', rate: 1 })
    expect(plan?.startAt).toBe(0)
    expectWithin(plan?.exitAt, DURATION - N - 2, DURATION - N)
  })
})

describe('planTransition: andamento igualado (a próxima acompanha até 8%)', () => {
  it('133 → 140 em 4/4: na batida, a próxima a 133/140 (toca a 133 BPM na troca), em compassos inteiros até N', () => {
    const { plan, summary } = planChecked(rock('a', 133), rockOnDownbeat('b', 140))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.rate).toBeCloseTo(133 / 140, 4)
    expect(summary.rate).toBe(plan?.rate)
    // Compassos de A de 1,8 s: 4 cabem em N.
    expect(plan?.crossfade).toBeCloseTo((4 * 240) / 133, 4)
  })

  it('140 → 133: a próxima, mais lenta, acelera (140/133)', () => {
    const { plan, summary } = planChecked(rock('a', 140), rock('b', 133))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.rate).toBeCloseTo(140 / 133, 4)
  })

  it('até 8%: 100 → 108,6 (7,9%) na batida; 100 → 109 (8,3%) e 100 → 131 cortam, andamentos diferentes', () => {
    expect(planChecked(rock('a', 100), rock('b', 108.6)).plan).toMatchObject({ kind: 'beat', rate: expect.closeTo(100 / 108.6, 4) })
    expect(planChecked(rock('a', 100), rock('b', 109)).summary).toMatchObject({ kind: 'cut', reason: 'tempo', rate: 1 })
    expect(planChecked(rock('a', 100), rock('b', 131)).summary).toMatchObject({ kind: 'cut', reason: 'tempo', rate: 1 })
  })

  it('A 191,7 BPM em 4 (tempo dobrado) e B 101,1 em 2: na batida pela metade de A, a próxima a 95,85/101,1', () => {
    // Com k = ½, o compasso de B (2 tempos a 95,85) dura o de A (4 tempos a 191,7).
    const { plan, summary } = planChecked(rock('a', 191.7), rock('b', 101.1, 2))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.rate).toBeCloseTo(95.85 / 101.1, 4)
  })

  it('o compasso de B pode durar metade do de A: 120 em 4 → 120 em 2 é na batida', () => {
    expect(planChecked(rock('a', 120), rock('b', 120, 2)).summary).toMatchObject({ kind: 'beat', reason: 'match', rate: 1 })
  })

  it('A em 4 e B em 3 no mesmo andamento: corte (compassos diferentes)', () => {
    expect(planChecked(rock('a', 120), rock('b', 120, 3)).summary).toMatchObject({ kind: 'cut', reason: 'meter', rate: 1 })
  })
})

describe('planTransition: corte na batida', () => {
  it('120 em 4/4 → 90 em 3/4: compassos diferentes; as rampas acabam no tempo forte de A, com B no dela', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 90, 3))
    expect(summary).toMatchObject({ kind: 'cut', reason: 'meter' })
    expect(plan).toMatchObject({ exitAt: expect.closeTo(110.42, 6), startAt: expect.closeTo(0.42, 6), crossfade: 0.08 })
  })

  it('120 → 96: andamentos diferentes demais (20%)', () => {
    expect(planChecked(rock('a', 120), rock('b', 96)).summary).toMatchObject({ kind: 'cut', reason: 'tempo' })
  })

  it('N menor que um compasso de A: não cabe a troca na batida', () => {
    // N = 1,5 s e compassos de 2 s, mesmo com os andamentos iguais.
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120), 1.5)
    expect(summary).toMatchObject({ kind: 'cut', reason: 'drift' })
    expect(plan?.crossfade).toBe(0.08)
  })

  it('o corte dura 0,08 s em qualquer andamento e acaba no tempo forte de A', () => {
    // Os tempos fortes de A no último compasso antes de 112 s: 110,5 s (120 BPM), 110,9 s (200) e 108,5 s (60).
    const cases: [number, number][] = [[120, 110.5], [200, 110.9], [60, 108.5]]
    for (const [bpm, downbeat] of cases) {
      const { plan } = planChecked(rock('a', bpm), rock('b', 90, 3))
      expect(plan?.crossfade, `${bpm} BPM`).toBe(0.08)
      expect((plan?.exitAt ?? 0) + (plan?.crossfade ?? 0), `${bpm} BPM`).toBeCloseTo(downbeat, 4)
    }
  })
})

describe('planTransition: suave na frase', () => {
  it('piano → rock: sai no respiro do piano (esta música sem batida clara)', () => {
    const { plan, summary } = planChecked(piano('a', NEAR), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
    expectWithin(plan?.exitAt, 110.8, 111.3)
    expect(plan?.crossfade).toBe(N)
    expect(plan?.startAt).toBe(0)
  })

  it('nenhuma das duas com batida clara: no respiro', () => {
    const { plan, summary } = planChecked(piano('a', NEAR), piano('b'))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-both' })
    expectWithin(plan?.exitAt, 110.8, 111.3)
  })

  it('sem batida e sem pausa perto do fim: no próprio ponto de hoje', () => {
    const { plan, summary } = planChecked(piano('a'), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a', bpmA: null })
    expect(summary.bpmB).toBeCloseTo(120, 3)
    expect(plan?.exitAt).toBe(DURATION - N)
  })

  it('entrada alinhada desligada: na frase, mesmo com as duas na batida', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120), N, false)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'unaligned' })
    expect(plan).toMatchObject({ exitAt: 110.5, startAt: 0, crossfade: N, preroll: 0 })
  })
})

describe('planTransition: emenda comum', () => {
  it('o hino toca sempre até o fim', () => {
    const hymn: TransitionSide = { ...rock('a', 120), tag: 'hino' }
    const plainHymn = { kind: 'plain', reason: 'hymn', bpmA: null, bpmB: null, secondsBeforeEnd: null, rate: 1 }
    expect(planChecked(hymn, rock('b', 120)).summary).toEqual(plainHymn)
    expect(planChecked({ ...hymn, rhythm: null }, rock('b', 120)).summary.reason).toBe('hymn')
  })

  it('a próxima marcada como hino também: emenda comum, do começo dela e no andamento dela', () => {
    // A 112 → hino a 120 (7%): na batida, o hino entraria num tempo forte, acelerado ou freado.
    const plainHymn = { kind: 'plain', reason: 'hymn-next', bpmA: null, bpmB: null, secondsBeforeEnd: null, rate: 1 }
    for (const bpmA of [112, 120]) {
      expect(planChecked(rock('a', bpmA), rock('b', 120, 4, STEADY, { tag: 'hino' })).summary).toEqual(plainHymn)
    }
    expect(planChecked(rock('a', 120), { ...rock('b', 120), tag: 'hino', rhythm: null }).summary.reason).toBe('hymn-next')
    // As duas são hino: vale o motivo desta (o hino toca até o fim).
    expect(planChecked({ ...rock('a', 120), tag: 'hino' }, { ...rock('b', 120), tag: 'hino' }).summary.reason).toBe('hymn')
  })

  it('análise pendente em A ou em B: ritmo ou forma de onda faltando', () => {
    const a = rock('a', 120)
    const b = rock('b', 120)
    for (const pending of [{ ...a, rhythm: null }, { ...a, rhythm: undefined }, { ...a, waveform: null }]) {
      expect(planChecked(pending, b).summary).toMatchObject({ kind: 'plain', reason: 'pending-a', bpmA: null, bpmB: null })
    }
    for (const pending of [{ ...b, rhythm: undefined }, { ...b, waveform: null }]) {
      expect(planChecked(a, pending).summary.reason).toBe('pending-b')
    }
  })

  it('análise que falhou ou foi pulada, em A ou em B', () => {
    const a = rock('a', 120)
    const b = rock('b', 120)
    for (const rhythm of [FAILED, SKIPPED]) {
      expect(planChecked({ ...a, rhythm }, b).summary.reason).toBe('failed-a')
      expect(planChecked(a, { ...b, rhythm }).summary.reason).toBe('failed-b')
    }
  })

  it('A vem antes de B, e a falha vem antes da forma de onda faltando (áudio longo demais)', () => {
    const a = rock('a', 120)
    const b = rock('b', 120)
    expect(planChecked({ ...a, rhythm: FAILED }, { ...b, rhythm: null }).summary.reason).toBe('failed-a')
    expect(planChecked({ ...a, rhythm: null }, { ...b, rhythm: FAILED }).summary.reason).toBe('pending-a')
    expect(planChecked({ ...a, rhythm: SKIPPED, waveform: null }, b).summary.reason).toBe('failed-a')
    expect(planChecked(a, { ...b, rhythm: SKIPPED, waveform: undefined }).summary.reason).toBe('failed-b')
  })

  it('A com 25 s: curta demais para escolher o momento', () => {
    const short = side('a', gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 24.5 }), waveformOf(25, STEADY))
    expect(planChecked(short, rock('b', 120)).summary).toMatchObject({ kind: 'plain', reason: 'short' })
  })

  it('próxima com menos de N + 4 s depois do começo: curta', () => {
    const short = side('b', gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 10.5 }), waveformOf(11, STEADY))
    expect(planChecked(rock('a', 120), short).summary).toMatchObject({ kind: 'plain', reason: 'short' })
  })
})

describe('planTransition: saída e entrada', () => {
  it('Trim In marcado na próxima: a entrada parte dele', () => {
    // Na batida, o tempo forte de 10,5 s cai em D (110,5 s): a troca começa 0,3 s antes.
    const trimmed = { regionStart: 10.2, trimmedIn: true }
    expect(planChecked(rock('a', 120), rock('b', 120, 4, STEADY, trimmed)).plan).toMatchObject({ startAt: 10.2, exitAt: expect.closeTo(110.2, 6) })
    expect(planChecked(piano('a', BREATH), rock('b', 120, 4, STEADY, trimmed)).plan?.startAt).toBe(10.2)
  })

  it('sem Trim In, a próxima entra no começo musical (pula o silêncio)', () => {
    const silentHead: LevelSegment[] = [{ to: 2, db: -70 }, { to: DURATION, db: -15 }]
    expect(planChecked(piano('a', BREATH), piano('b', silentHead)).plan?.startAt).toBeCloseTo(2, 6)
  })

  it('sem a marca do modelo nos 8 s do começo: na batida, do começo dela, pelo ponto da grade na fase votada', () => {
    // Batidas desde 1 s, tempos fortes marcados só a partir de 9 s: pela grade e pela fase votada, o primeiro é
    // 1 s, e ele cai em D (112,5 s); a troca começa 1 s antes.
    const steady = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 1, to: DURATION - 0.5 })
    const downbeats = Float32Array.from([...steady.downbeats].filter((t) => t >= 9))
    const b = side('b', { ...steady, downbeats }, waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan).toMatchObject({ startAt: 0, exitAt: expect.closeTo(111.5, 3) })
  })

  it('sem tempo forte nem batida nos 8 s do começo, a próxima entra na frase', () => {
    // Introdução sem pulso: a primeira batida vem 10 s depois do começo musical.
    const b = side('b', gridRhythm({ bpm: 120, beatsPerBar: 4, from: 10, to: DURATION - 0.5 }), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan?.startAt).toBe(0)
  })

  it('próxima de N + 4 s com o primeiro tempo forte marcado em 6,5 s: na batida, do começo dela, e dura a troca inteira', () => {
    // N = 12 e B de 16 s: sem marca no primeiro compasso, vale o ponto da grade (0,5 s).
    const beats = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 15.5 })
    const downbeats = Float32Array.from([...beats.downbeats].filter((t) => t >= 6.5))
    const b = side('b', { ...beats, downbeats }, waveformOf(16, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b, 12)
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.startAt).toBe(0)
    expect((plan?.startAt ?? 0) + (plan?.crossfade ?? 0) * (plan?.rate ?? 1)).toBeLessThanOrEqual(16)
  })

  it('o ponto de hoje conta do fim musical, sem a cauda em silêncio', () => {
    // A música acaba em 110 s: ponto de hoje em 102 s, e a saída fica no respiro de 100,8 s (contado do fim
    // da região, o ponto de hoje cairia em 112 s, no silêncio).
    const { plan } = planChecked(piano('a', breaths([100.8], 110)), rock('b', 120))
    expectWithin(plan?.exitAt, 100.8, 101.3)
  })

  it('com Trim Out marcado, vale o fim do operador', () => {
    // Trim Out em 118 s: ponto de hoje em 110 s, e a saída fica no respiro de 108,6 s (pelo fim musical, 110 s,
    // ficaria no de 100,8 s).
    const a = piano('a', breaths([100.8, 108.6], 110), { regionEnd: 118, trimmedOut: true })
    expectWithin(planChecked(a, rock('b', 120)).plan?.exitAt, 108.6, 109.1)
  })
})

describe('planTransition: análise estranha (sem exceção nem NaN)', () => {
  it('zero batidas, uma batida ou só tempos fortes: na frase ou emenda comum', () => {
    const odd = [rhythmOf([], []), rhythmOf([50], [50]), { ...rhythmOf([], []), downbeats: steadyBeats(120).downbeats }]
    for (const rhythm of odd) {
      for (const levels of [STEADY, BREATH]) {
        const a = side('a', rhythm, waveformOf(DURATION, levels))
        const b = side('b', rhythm, waveformOf(DURATION, levels))
        const pairs: [TransitionSide, TransitionSide][] = [[a, rock('b', 120)], [rock('a', 120), b], [a, b]]
        for (const [x, y] of pairs) expect(['plain', 'phrase']).toContain(planChecked(x, y).summary.kind)
      }
    }
  })

  it('batidas fora da região: antes do Trim In, ou Trim Out antes das batidas', () => {
    const early = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 40 })
    const late = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 100, to: DURATION - 0.5 })
    const sides = [
      side('a', early, waveformOf(DURATION, BREATH), { regionStart: 50, trimmedIn: true }),
      side('a', late, waveformOf(DURATION, breaths([70])), { regionEnd: 90, trimmedOut: true }),
    ]
    for (const a of sides) expect(planChecked(a, rock('b', 120)).summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
  })

  it('Trim Out da próxima antes das batidas dela: na frase, a próxima sem batida clara', () => {
    const late = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 12.5, to: DURATION - 0.5 })
    const b = side('b', late, waveformOf(DURATION, STEADY), { regionEnd: 12, trimmedOut: true })
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan?.startAt).toBe(0)
  })

  it('batidas da próxima depois do Trim Out não contam na medida dela', () => {
    // Região de 14 s com só 7 batidas (0,5 a 3,5 s); depois do Trim Out, a música segue a 120 BPM.
    const all = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: DURATION - 0.5 })
    const kept = (t: number): boolean => t <= 3.5 || t >= 14.5
    const rhythm = rhythmOf([...all.beats].filter(kept), [...all.downbeats].filter(kept))
    const b = side('b', rhythm, waveformOf(DURATION, STEADY), { regionEnd: 14, trimmedOut: true })
    expect(planChecked(rock('a', 120), b).summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b', bpmB: null })
  })

  it('duração 0 ou números inválidos: emenda comum (curta)', () => {
    const empty: AssetWaveform = { duration: 0, peak: new Uint8Array(0), rms: new Uint8Array(0) }
    const zero = side('a', rhythmOf([], []), empty)
    expect(planChecked(zero, rock('b', 120)).summary).toMatchObject({ kind: 'plain', reason: 'short' })
    expect(planChecked(rock('a', 120), { ...zero, cueId: 'b' }).summary).toMatchObject({ kind: 'plain', reason: 'short' })
    for (const n of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(planChecked(rock('a', 120), rock('b', 120), n).summary.reason).toBe('short')
    }
    expect(planChecked(rock('a', 120, 4, STEADY, { regionEnd: Number.NaN }), rock('b', 120)).summary.reason).toBe('short')
  })

  it('plano que fugiria das invariantes vira emenda comum (N minúsculo, fora do editor)', () => {
    // Trim Out em 104,2 s, no meio do respiro, e N = 0,01 s: a pausa (104,175 s) não deixa troca.
    const a = piano('a', BREATH, { regionEnd: 104.2, trimmedOut: true })
    expect(planChecked(a, rock('b', 120), 0.01).summary).toMatchObject({ kind: 'plain', reason: 'short' })
  })
})
