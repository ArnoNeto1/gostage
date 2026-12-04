import { describe, expect, it } from 'vitest'
import { PREROLL_SECONDS } from '../src/audio/followPlan'
import type { TransitionSide } from '../src/audio/transition/planTransition'
import { steadyWindow } from '../src/audio/transition/rhythmWindow'
import { RHYTHM_VERSION, type AnalyzedRhythm } from '../src/domain/rhythm'
import type { AssetRhythm, AssetWaveform } from '../src/domain/types'
import { DURATION, N, STEADY, planChecked, rock, side, steadyBeats } from './planFixtures'
import { gridRhythm, waveformOf, type LevelSegment } from './rhythmFixtures'

// Faixas de 120 s. Com A a 120 BPM em 4/4 e N = 8 s: o ponto de hoje é 112 s, a janela de saída vai
// de 96 a 112 s e, sem virada de energia, o fim de frase é o tempo forte do compasso 48 (96,5 s).
// As faixas comuns e a conferência das invariantes (`planChecked`) ficam em tests/planFixtures.ts.

const FAILED: AssetRhythm = { status: 'failed', version: RHYTHM_VERSION }
const SKIPPED: AssetRhythm = { status: 'skipped', version: RHYTHM_VERSION }

/** −15 dB com respiros de 0,5 s (−55 dB) nos instantes dados e silêncio a partir de `silentFrom`. */
function breaths(times: number[], silentFrom = DURATION): LevelSegment[] {
  const levels: LevelSegment[] = []
  for (const t of times) levels.push({ to: t, db: -15 }, { to: t + 0.5, db: -55 })
  levels.push({ to: silentFrom, db: -15 }, { to: DURATION, db: -70 })
  return levels
}

/** Respiro em 104 s, dentro da janela de saída. */
const BREATH = breaths([104])

function rhythmOf(beats: number[], downbeats: number[]): AnalyzedRhythm {
  return {
    status: 'analyzed',
    version: RHYTHM_VERSION,
    beats: Float32Array.from(beats),
    downbeats: Float32Array.from(downbeats),
    strength: new Uint8Array(beats.length).fill(200),
  }
}

/** Piano livre: acordes em instantes irregulares (0,7 a 2,3 s), sem batida clara nem tempos fortes. */
function piano(cueId: string, levels = STEADY, extra: Partial<TransitionSide> = {}): TransitionSide {
  const chords: number[] = []
  for (let t = 0.3, k = 0; t < DURATION; k++) {
    chords.push(t)
    t += 0.7 + ((k * 7) % 5) * 0.4
  }
  return side(cueId, rhythmOf(chords, []), waveformOf(DURATION, levels), extra)
}

function expectWithin(value: number | undefined, from: number, to: number): void {
  expect(value).toBeGreaterThanOrEqual(from)
  expect(value).toBeLessThanOrEqual(to)
}

describe('planTransition: na batida', () => {
  it('120 → 120,5 BPM em 4/4: compassos inteiros até N, e a próxima acompanha o andamento', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120.5))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(summary.bpmA).toBeCloseTo(120, 3)
    expect(summary.bpmB).toBeCloseTo(120.5, 3)
    // 0,42% de diferença: na velocidade normal, as batidas se afastariam 33 ms nos 4 compassos de 2 s (N).
    expect(plan?.crossfade).toBeCloseTo(8, 6)
    expect(plan?.rate).toBeCloseTo(120 / 120.5, 6)
    expect(summary.rate).toBe(plan?.rate)
  })

  it('120 → 120,2: as batidas se afastam menos de 30 ms até o fim da troca, e a próxima toca na velocidade normal', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120.2))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match', rate: 1 })
    expect(plan).toMatchObject({ rate: 1 })
    expect(plan?.crossfade).toBeCloseTo(8, 6)
  })

  it('sai num tempo forte de A (fim de frase) e a próxima entra no primeiro tempo forte dela', () => {
    const { plan } = planChecked(rock('a', 120), rock('b', 120))
    expect(plan?.exitAt).toBeCloseTo(96.5, 6)
    expect(plan?.startAt).toBeCloseTo(0.5, 6)
    expect(plan?.preroll).toBe(PREROLL_SECONDS)
  })

  it('120 → 120: N arredondado para baixo em compassos inteiros', () => {
    const cases: [number, number][] = [[9, 8], [8, 8], [3, 2]]
    for (const [n, crossfade] of cases) {
      const { plan, summary } = planChecked(rock('a', 120), rock('b', 120), n)
      expect(summary.kind).toBe('beat')
      expect(plan?.crossfade).toBeCloseTo(crossfade, 6)
    }
  })

  it('120 → 60 (meio tempo) também é na batida', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 60))
    expect(summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(plan?.crossfade).toBeCloseTo(8, 6)
    expect(plan?.rate).toBe(1)
  })

  it('a grade nunca leva a saída para depois do ponto de hoje: volta um compasso', () => {
    // Grade a partir de 0,004 s; o modelo marcou o tempo forte de 112,004 s em 111,996 s. Levado à
    // grade, o fim de frase passaria do ponto de hoje (112 s): a saída fica no tempo forte anterior.
    // A saída final vem da grade local do trecho da troca, a menos de 1 ms da grade da janela.
    const beats = Array.from({ length: 239 }, (_, k) => 0.004 + 0.5 * k).map((t) => (Math.abs(t - 112.004) < 1e-6 ? 111.996 : t))
    const a = side('a', rhythmOf(beats, beats.filter((_, k) => k % 4 === 0)), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary.kind).toBe('beat')
    expect(plan?.exitAt).toBeCloseTo(110.004, 2)
  })

  it('a grade nunca leva a entrada para antes do Trim In', () => {
    // O modelo marcou o tempo forte de 10,5 s em 10,508 s, e o Trim In está em 10,505 s.
    const beats = Array.from({ length: 239 }, (_, k) => 0.5 + 0.5 * k).map((t) => (t === 10.5 ? 10.508 : t))
    const trimmed = { regionStart: 10.505, trimmedIn: true }
    const b = side('b', rhythmOf(beats, beats.filter((_, k) => k % 4 === 0)), waveformOf(DURATION, STEADY), trimmed)
    expect(planChecked(rock('a', 120), b).plan?.startAt).toBe(10.505)
  })
})

describe('planTransition: trecho firme perto da troca', () => {
  it('A com final mais lento: sai na batida dentro do trecho firme, sem a troca entrar no trecho lento', () => {
    const fast: number[] = []
    for (let k = 0; 0.5 + 0.5 * k < 110; k++) fast.push(0.5 + 0.5 * k)
    const slow: number[] = []
    for (let j = 0; 110 + 0.6 * j <= 120; j++) slow.push(110 + 0.6 * j)
    const beats = [...fast, ...slow].map((t) => Math.round(t / 0.02) * 0.02)
    const downs = beats.filter((_, i) => i % 4 === 0)
    const rhythm = rhythmOf(beats, downs)
    const a = side('a', rhythm, waveformOf(DURATION, STEADY))
    const steadyTo = steadyWindow(rhythm, 96 - 8, DURATION, 'end').metrics.steadyTo
    expect(steadyTo).not.toBeNull()
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary.kind).toBe('beat')
    expect(plan?.exitAt).toBeLessThanOrEqual((steadyTo ?? 0) - N)
    expect((plan?.exitAt ?? 0) + (plan?.crossfade ?? 0)).toBeLessThanOrEqual(110.5)
  })
})

describe('planTransition: fim de frase contado do começo da música', () => {
  // A apressada nos primeiros 50 s (0,505 s por batida), depois a 120 BPM; tempo forte a cada 4 batidas.
  // A grade da janela do fim, estendida para trás, tira da fase os tempos fortes de antes de ~27 s. A
  // contagem dos compassos parte do primeiro tempo forte da música (0,5 s): o compasso 48 (múltiplo de 8)
  // começa em 97 s. Contada do primeiro tempo forte que passou no filtro, a saída iria para 107 s.
  const beats: number[] = []
  for (let k = 0; k < 239; k++) beats.push(k < 100 ? 0.5 + 0.505 * k : 50.495 + 0.5 * (k - 99))
  const quantized = beats.map((t) => Math.round(t / 0.02) * 0.02)
  const rushed = rhythmOf(quantized, quantized.filter((_, k) => k % 4 === 0))

  it('na batida e na frase, a saída cai no compasso 48, como na 0.7.3', () => {
    const beat = planChecked(side('a', rushed, waveformOf(DURATION, STEADY)), rock('b', 120))
    expect(beat.summary).toMatchObject({ kind: 'beat', reason: 'match' })
    expect(beat.plan?.exitAt).toBeCloseTo(97, 2)
    const phrase = planChecked(side('a', rushed, waveformOf(DURATION, STEADY)), piano('b'))
    expect(phrase.summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(phrase.plan?.exitAt).toBeCloseTo(97, 2)
  })
})

describe('planTransition: andamento igualado (a próxima acompanha até 8%)', () => {
  it('133 → 140 em 4/4: na batida, a próxima a 133/140 (toca a 133 BPM na troca), em compassos inteiros até N', () => {
    const { plan, summary } = planChecked(rock('a', 133), rock('b', 140))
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
  it('120 em 4/4 → 90 em 3/4: compassos diferentes', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 90, 3))
    expect(summary).toMatchObject({ kind: 'cut', reason: 'meter' })
    expect(plan?.exitAt).toBeCloseTo(96.5, 6)
    expect(plan?.startAt).toBeCloseTo(0.5, 6)
  })

  it('120 → 96: andamentos diferentes demais (20%)', () => {
    expect(planChecked(rock('a', 120), rock('b', 96)).summary).toMatchObject({ kind: 'cut', reason: 'tempo' })
  })

  it('N menor que um compasso de A: não cabe a troca na batida', () => {
    // N = 1,5 s e compassos de 2 s, mesmo com os andamentos iguais.
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120), 1.5)
    expect(summary).toMatchObject({ kind: 'cut', reason: 'drift' })
    expect(plan?.crossfade).toBeCloseTo(0.5, 6)
  })

  it('o corte dura um tempo de A, entre 0,25 e 0,75 s', () => {
    expect(planChecked(rock('a', 120), rock('b', 90, 3)).plan?.crossfade).toBeCloseTo(0.5, 6)
    expect(planChecked(rock('a', 200), rock('b', 90, 3)).plan?.crossfade).toBeCloseTo(0.3, 6)
    expect(planChecked(rock('a', 60), rock('b', 90, 3)).plan?.crossfade).toBeCloseTo(0.75, 6)
  })
})

describe('planTransition: suave na frase', () => {
  it('piano → rock: sai no respiro do piano (esta música sem batida clara)', () => {
    const { plan, summary } = planChecked(piano('a', BREATH), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
    expectWithin(plan?.exitAt, 104, 104.5)
    expect(plan?.crossfade).toBe(N)
    expect(plan?.startAt).toBe(0)
  })

  it('rock → piano: sai no fim de frase do rock (a próxima sem batida clara)', () => {
    // A parte final (−20 dB) começa no compasso 52: a virada de energia vence o múltiplo de 8 (96,5 s).
    const outro: LevelSegment[] = [{ to: 104.5, db: -12 }, { to: DURATION, db: -20 }]
    const { plan, summary } = planChecked(rock('a', 120, 4, outro), piano('b'))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan?.exitAt).toBeCloseTo(104.5, 6)
  })

  it('nenhuma das duas com batida clara: no respiro', () => {
    const { plan, summary } = planChecked(piano('a', BREATH), piano('b'))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-both' })
    expectWithin(plan?.exitAt, 104, 104.5)
  })

  it('entrada alinhada desligada: na frase, mesmo com as duas na batida', () => {
    const { plan, summary } = planChecked(rock('a', 120), rock('b', 120), N, false)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'unaligned' })
    expect(plan).toMatchObject({ exitAt: 96.5, startAt: 0, crossfade: N, preroll: 0 })
  })

  it('sem tempo forte de A na janela de saída: no respiro, como se A não tivesse batida clara', () => {
    const steady = steadyBeats(120)
    const downbeats = Float32Array.from([...steady.downbeats].filter((t) => t < 95 || t > 113))
    const a = side('a', { ...steady, downbeats }, waveformOf(DURATION, BREATH))
    const { plan, summary } = planChecked(a, rock('b', 120))
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-a' })
    expectWithin(plan?.exitAt, 104, 104.5)
  })
})

describe('planTransition: emenda comum', () => {
  it('sem batida e sem pausa perto do fim', () => {
    const { summary } = planChecked(piano('a'), rock('b', 120))
    expect(summary).toMatchObject({ kind: 'plain', reason: 'no-exit', bpmA: null })
    expect(summary.bpmB).toBeCloseTo(120, 3)
  })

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
    const trimmed = { regionStart: 10.2, trimmedIn: true }
    expect(planChecked(rock('a', 120), rock('b', 120, 4, STEADY, trimmed)).plan?.startAt).toBeCloseTo(10.5, 6)
    expect(planChecked(piano('a', BREATH), rock('b', 120, 4, STEADY, trimmed)).plan?.startAt).toBe(10.2)
  })

  it('sem Trim In, a próxima entra no começo musical (pula o silêncio)', () => {
    const silentHead: LevelSegment[] = [{ to: 2, db: -70 }, { to: DURATION, db: -15 }]
    expect(planChecked(piano('a', BREATH), piano('b', silentHead)).plan?.startAt).toBeCloseTo(2, 6)
  })

  it('sem tempo forte nos 8 s do começo, a próxima entra na primeira batida, num corte', () => {
    // Sem tempo forte, nenhum trecho de troca de B é conferido: corte na batida (sem trecho firme).
    const steady = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 1, to: DURATION - 0.5 })
    const downbeats = Float32Array.from([...steady.downbeats].filter((t) => t >= 9))
    const b = side('b', { ...steady, downbeats }, waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'cut', reason: 'unsteady' })
    expect(plan?.startAt).toBeCloseTo(1, 6)
  })

  it('sem tempo forte nem batida nos 8 s do começo, a próxima entra na frase', () => {
    // Introdução sem pulso: a primeira batida vem 10 s depois do começo musical.
    const b = side('b', gridRhythm({ bpm: 120, beatsPerBar: 4, from: 10, to: DURATION - 0.5 }), waveformOf(DURATION, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan?.startAt).toBe(0)
  })

  it('na batida, a próxima precisa durar a troca e mais 4 s depois de entrar: senão, na frase', () => {
    // N = 12 e B de 16 s com o 1º tempo forte em 6,5 s: na batida, B tocaria de 6,5 a 16 s e acabaria
    // 2,5 s antes do fim da troca (12 s). Na frase, B entra do começo e dura a troca inteira.
    const beats = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0.5, to: 15.5 })
    const downbeats = Float32Array.from([...beats.downbeats].filter((t) => t >= 6.5))
    const b = side('b', { ...beats, downbeats }, waveformOf(16, STEADY))
    const { plan, summary } = planChecked(rock('a', 120), b, 12)
    expect(summary).toMatchObject({ kind: 'phrase', reason: 'no-beat-b' })
    expect(plan).toMatchObject({ startAt: 0, crossfade: 12 })
  })

  it('o ponto de hoje conta do fim musical, sem a cauda em silêncio', () => {
    // A música acaba em 110 s: ponto de hoje em 102 s, e o respiro de 106 s fica fora da janela.
    const { plan } = planChecked(piano('a', breaths([98, 106], 110)), rock('b', 120))
    expectWithin(plan?.exitAt, 98, 98.5)
  })

  it('com Trim Out marcado, vale o fim do operador', () => {
    // Trim Out em 118 s: ponto de hoje em 110 s; os dois respiros empatam e vence o mais perto dele.
    const a = piano('a', breaths([98, 106], 110), { regionEnd: 118, trimmedOut: true })
    expectWithin(planChecked(a, rock('b', 120)).plan?.exitAt, 106, 106.5)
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
