import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AlignedEntry } from '../src/audio/alignedEntry'
import type { FollowPlan } from '../src/audio/followPlan'
import { beat, followBeat, installFakeAudio, playingA, removeFakeAudio, trackB } from './support/cuePlayerRig'
import { BEAT, FakeChannel, noCommit } from './support/fakeEntryChannel'

// Andamento igualado (`plan.rate` ≠ 1): B toca na velocidade base desde que começa, o empurrão é relativo
// a ela e, depois que A sai da troca, a velocidade volta a 1 em 8 s, um passo por vez. Os outros casos da
// entrada alinhada: tests/alignedEntry.test.ts e tests/alignedEntryCommit.test.ts.

const STEP = 0.02

/** Na batida com B a 1,05: B abre 2,1 s de arquivo antes do ponto de entrada (em 3,9 s), o que ela toca em 2 s. */
const FAST: FollowPlan = { ...BEAT, rate: 1.05 }

/** Onde B deveria estar (s, no arquivo) com A em `aPosition`: o alvo anda 1,05 s a cada segundo de A. */
const target = (aPosition: number): number => FAST.startAt + (aPosition - FAST.exitAt) * FAST.rate

/**
 * Relógio na mão: cada passo (20 ms) anda A e, se ela já toca, B (na velocidade dela). O play() de B
 * resolve no passo seguinte ao começo.
 */
function clock(entry: AlignedEntry, a: FakeChannel, b: FakeChannel) {
  let now = 100
  return {
    now: (): number => now,
    step(): boolean {
      now += STEP
      if (a.position !== null && (a.status === 'playing' || a.status === 'fading')) a.position += STEP
      if (b.status === 'loading' && b.isStarted) b.status = 'playing'
      else if (b.status === 'playing' && b.position !== null) b.position += STEP * b.rate
      return entry.tick(now)
    },
  }
}

/** A já 1,5 s depois do ponto: a troca é agendada e o alinhamento acaba no mesmo passo, com B na base. */
function holding() {
  const a = new FakeChannel({ position: 41.5 })
  const b = new FakeChannel({ position: target(41.5), openAt: 3.9 })
  const entry = new AlignedEntry(a, b, FAST, noCommit)
  expect(entry.tick(400)).toBe(false)
  expect([entry.committed, b.rate]).toEqual([true, 1.05])
  return { a, b, entry }
}

describe('AlignedEntry com o andamento igualado: B na velocidade base', () => {
  it('B começa na base quando A chega a exitAt − (startAt − openAt)/rate − 30 ms', () => {
    // startAt 0,5 s, menor que o pré-rolo: B abre no Trim In e toca 0,5 s de arquivo em 0,476 s.
    const a = new FakeChannel({ position: 39.49 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 0, openAt: 0 })
    const entry = new AlignedEntry(a, b, { ...FAST, startAt: 0.5 }, noCommit)
    expect(entry.tick(100)).toBe(false)
    expect(b.starts).toBe(0) // a hora dela: 40 − 0,476 − 0,03 = 39,494
    a.position = 39.5
    expect(entry.tick(100.01)).toBe(false)
    expect(b.starts).toBe(1)
    expect(b.rates).toEqual([1.05])
  })

  it('o empurrão multiplica a base (1,05·0,9 adiantada, 1,05·1,1 atrasada); alinhada, volta à base', () => {
    const a = new FakeChannel({ position: 39 })
    const b = new FakeChannel({ position: target(39) + 0.05, openAt: 3.9 })
    const entry = new AlignedEntry(a, b, FAST, noCommit)
    expect(entry.tick(200)).toBe(false)
    expect(b.rate).toBeCloseTo(1.05 * 0.9, 12)
    a.position = 39.02
    b.position = target(39.02)
    expect(entry.tick(200.02)).toBe(false)
    expect(b.rate).toBe(1.05)
    a.position = 39.04
    b.position = target(39.04) - 0.05
    expect(entry.tick(200.04)).toBe(false)
    expect(b.rate).toBeCloseTo(1.05 * 1.1, 12)
    expect(b.seeks).toEqual([])
  })
})

describe('AlignedEntry com o andamento igualado: depois da troca, a velocidade volta a 1', () => {
  it('alinhada, B fica na base até A sair da troca; então desce a 1 em 8 s, um passo por vez, e a entrada acaba', () => {
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 3.9, openAt: 3.9 })
    const entry = new AlignedEntry(a, b, FAST, noCommit)
    const run = clock(entry, a, b)
    // A troca sai no ponto e a entrada segue viva (A ainda descendo), com B na base.
    while ((a.position ?? 0) < 42) expect(run.step()).toBe(false)
    expect([b.starts, b.rates[0], b.rate]).toEqual([1, 1.05, 1.05])
    expect(a.fades).toHaveLength(1)
    expect(b.entries).toHaveLength(1)
    expect(Math.abs((b.position ?? 0) - target(a.position ?? 0))).toBeLessThanOrEqual(0.008)
    const calls = b.rates.length
    // A acabou (o fim da descida dela): a volta começa no relógio do áudio.
    a.status = 'ended'
    a.position = null
    const left = run.now() + STEP
    const ramp: Array<{ t: number; rate: number }> = []
    let done = false
    for (let n = 0; n < 1000 && !done; n++) {
      done = run.step()
      ramp.push({ t: run.now() - left, rate: b.rate })
    }
    expect(done).toBe(true)
    const last = ramp[ramp.length - 1]
    expect(last.t).toBeGreaterThanOrEqual(8 - 1e-6)
    expect(last.t).toBeLessThan(8 + STEP + 1e-6)
    expect(last.rate).toBe(1)
    for (const { t, rate } of ramp.slice(0, -1)) expect(rate).toBeCloseTo(1.05 - (0.05 * t) / 8, 9)
    // Um setRate por passo: o primeiro passo da volta já estava na base, e o último põe 1.
    expect(b.rates.length - calls).toBe(ramp.length - 1)
    expect(entry.tick(run.now() + 1)).toBe(true)
  })

  it('A sai da troca no meio do alinhamento (pausada depois do compromisso): a volta parte da base, não do empurrão', () => {
    const a = new FakeChannel({ position: 39.96875 })
    const b = new FakeChannel({ position: target(39.96875) - 0.02, openAt: 3.9 }) // 20 ms atrasada
    const entry = new AlignedEntry(a, b, FAST, noCommit)
    expect(entry.tick(300)).toBe(false) // o compromisso, e B empurrada
    expect(entry.committed).toBe(true)
    expect(b.rate).toBeCloseTo(1.05 * 1.1, 12)
    a.status = 'paused'
    expect(entry.tick(300.25)).toBe(false)
    expect(b.rate).toBe(1.05)
    expect(entry.tick(304.25)).toBe(false)
    expect(b.rate).toBeCloseTo(1.025, 12)
    expect(entry.tick(308.25)).toBe(true)
    expect(b.rate).toBe(1)
    expect(b.stops).toBe(0)
  })
})

describe('AlignedEntry com o andamento igualado: fim antes da hora, velocidade 1 na hora', () => {
  it.each(['fading', 'paused', 'stopping', 'ended', 'error'] as const)(
    'B %s (o operador mexeu nela, ou ela acabou) na espera ou na volta: a entrada acaba, B em 1',
    (status) => {
      const waiting = holding()
      waiting.b.status = status
      expect(waiting.entry.tick(400.25)).toBe(true)
      expect(waiting.b.rate).toBe(1)
      const returning = holding()
      returning.a.status = 'ended'
      returning.a.position = null
      expect(returning.entry.tick(400.25)).toBe(false) // a volta começa
      expect(returning.entry.tick(402.25)).toBe(false)
      expect(returning.b.rate).toBeCloseTo(1.0375, 12)
      returning.b.status = status
      expect(returning.entry.tick(402.5)).toBe(true)
      expect(returning.b.rate).toBe(1)
    },
  )

  it('abort() no pré-rolo: B para sem soar, A volta a poder emendar, e a velocidade vai a 1 na hora', () => {
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 3.9, openAt: 3.9 })
    const entry = new AlignedEntry(a, b, FAST, noCommit)
    expect(entry.tick(500)).toBe(false)
    expect(b.rate).toBe(1.05)
    entry.abort()
    expect([b.stops, a.rearms, b.rate]).toEqual([1, 1, 1])
    expect(b.rates).toEqual([1.05, 1])
  })

  it('A acaba sozinha antes do compromisso (o resgate): B entra já, na velocidade normal', () => {
    let commits = 0
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 3.9, openAt: 3.9 })
    const entry = new AlignedEntry(a, b, FAST, () => commits++)
    expect(entry.tick(600)).toBe(false)
    a.status = 'ended'
    expect(entry.tick(600.02)).toBe(true)
    expect(b.entries).toEqual([{ at: 600.02, duration: 3 }])
    expect(commits).toBe(1)
    expect(b.rates).toEqual([1.05, 1])
  })
})

describe('andamento igualado no motor de verdade', () => {
  beforeEach(installFakeAudio)
  afterEach(removeFakeAudio)

  it('na batida a 1,05: B abre 2,1 s antes do ponto de entrada e começa na base, as rampas saem no ponto e a velocidade termina em 1', async () => {
    const plan: FollowPlan = { ...beat, rate: 1.05 }
    const rig = await playingA()
    rig.player.setFollowPlan(rig.id, plan)
    expect(await rig.watchAt(78)).toBe(1)
    const { idB, fadeB, audioB } = followBeat(rig.player, rig.id, trackB, plan)
    expect(audioB.currentTime).toBeCloseTo(3.9, 9)
    // Sem esperar o <audio> de B abrir: ela começa (e ganha a velocidade) antes, e a velocidade vale quando ele abre.
    await rig.watchAt(78.02)
    expect(rig.player.get(idB)?.status).toBe('playing')
    expect(audioB.playbackRate).toBe(1.05)
    // Alinhada no alvo que anda 1,05 s por segundo de A: o compromisso agenda as duas rampas no ponto.
    audioB.currentTime = 6 + (79.97 - 80) * 1.05
    await rig.watchAt(79.97)
    expect(rig.committed).toEqual(['b'])
    expect(rig.fadeA.ramps.at(-1)?.value).toBe(0)
    expect(rig.fadeA.ramps.at(-1)?.time).toBeCloseTo(13.03, 9) // t0 = agora + 30 ms, e a troca de 3 s
    expect(fadeB.ramps.at(-1)).toEqual({ value: 1, time: rig.fadeA.ramps.at(-1)?.time })
    // Depois do ponto, B fica na base enquanto A desce.
    audioB.currentTime = 6 + 1.5 * 1.05
    await rig.watchAt(81.5)
    expect(audioB.playbackRate).toBe(1.05)
    // A acaba: a velocidade de B volta a 1 em 8 s no relógio do áudio, e B segue tocando.
    rig.audioA.ended = true
    await rig.watchAt(82)
    expect(rig.player.get(rig.id)).toBeUndefined()
    rig.ctx.currentTime = 14
    await rig.watchAt(82)
    expect(audioB.playbackRate).toBeCloseTo(1.025, 9)
    rig.ctx.currentTime = 18
    await rig.watchAt(82)
    expect(audioB.playbackRate).toBe(1)
    expect(rig.player.get(idB)?.status).toBe('playing')
  })
})
