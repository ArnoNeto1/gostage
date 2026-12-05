import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FollowPlan } from '../src/audio/followPlan'
import { audios, installFakeAudio, removeFakeAudio, setPlayLatency } from './support/cuePlayerRig'
import { disposeVampRigs, expectExactTurn, live, playingVamp, vampCue } from './support/vampRig'

// Repetir trecho: o trecho no começo do corte (o pré-rolo mudo do próximo abre antes do Trim In), o play()
// com atraso, os dois segmentos que se revezam (o que sai vira o próximo) e o estado inicial na entrada na
// batida. A volta exata comum: tests/vampTurn.test.ts.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  disposeVampRigs()
  removeFakeAudio()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Trecho de 1 s (10 a 11 s), o mínimo: as voltas vêm uma atrás da outra. */
const short = { ...vampCue, vampEnd: 11 }

describe('repetir trecho: o trecho no começo do corte', () => {
  it.each([
    ['no Trim In', 10],
    ['30 ms depois do Trim In', 9.97],
  ])('vampStart %s: o próximo abre mudo antes do Trim In e toda volta é exata', async (_name, trimIn) => {
    const rig = await playingVamp({ ...vampCue, trimIn })
    await rig.run(10 - trimIn + 3 * 4 + 0.5)
    expect(rig.turns).toHaveLength(3)
    for (const turn of rig.turns) expectExactTurn(turn)
    expect(rig.seekTurns()).toBe(0)
  })

  it.each([0.012, 0.015, 0.019])('com o play() levando %d s para andar, as voltas seguem exatas (trecho no Trim In)', async (latency) => {
    setPlayLatency(latency)
    const rig = await playingVamp({ ...vampCue, trimIn: 10 })
    await rig.run(3 * 4 + 0.5)
    expect(rig.turns).toHaveLength(3)
    for (const turn of rig.turns) expectExactTurn(turn)
    expect(rig.seekTurns()).toBe(0)
  })

  it('trecho no começo do arquivo (sem espaço para o pré-rolo): a volta sai pela busca, a repetição segue e nada abre antes de 0', async () => {
    const rig = await playingVamp({ ...vampCue, trimIn: 0, vampStart: 0, vampEnd: 4 })
    await rig.run(3 * 4 + 0.5)
    expect(rig.turns).toHaveLength(0)
    expect(rig.seekTurns()).toBe(3)
    expect(rig.info()?.vamp).toBe('repeating')
    expect(audios.every((audio) => audio.currentTime >= 0)).toBe(true)
    expect(audios.length).toBeLessThanOrEqual(2) // o próximo que nunca começou fica para a volta seguinte
  })
})

describe('repetir trecho: dois segmentos que se revezam', () => {
  it('50 voltas exatas com só dois <audio>: o que sai, já mudo, volta como o próximo', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rig = await playingVamp(short)
    let most = 0
    for (let n = 0; n < 4000 && rig.turns.length < 50; n++) {
      await rig.step()
      most = Math.max(most, live().length)
    }
    expect(rig.turns).toHaveLength(50)
    expect(most).toBeLessThanOrEqual(2)
    expect(audios).toHaveLength(2)
    for (const turn of rig.turns) expectExactTurn(turn, 10, 11)
    expect(rig.seekTurns()).toBe(0)
    expect(warn).not.toHaveBeenCalled()
  })

  it('o que sai volta parado na abertura, mudo e sem o empurrão, e só começa na hora dele', async () => {
    const rig = await playingVamp({ ...vampCue, trimIn: 10 })
    rig.channel()?.setRate(1.05)
    await rig.until(() => rig.turns.length === 1)
    const old = rig.turns[0].old
    await rig.run(0.2) // a passagem acabou e a reciclagem também
    expect(old.closed).toBe(false)
    expect(old.paused).toBe(true)
    expect(old.currentTime).toBeCloseTo(9.5, 9)
    await rig.until(() => rig.turns.length === 2)
    expect(rig.turns[1].fresh).toBe(old)
    expectExactTurn(rig.turns[1], 10, 14, 1.05)
  })

  it('reciclagem que falha (erro no segmento que saiu): abre um novo, como antes, e as voltas seguem exatas', async () => {
    const rig = await playingVamp(short)
    await rig.until(() => rig.turns.length === 2)
    rig.turns[1].old.dispatchEvent(new Event('error'))
    let most = 0
    for (let n = 0; n < 1000 && rig.turns.length < 6; n++) {
      await rig.step()
      most = Math.max(most, live().length)
    }
    expect(most).toBeLessThanOrEqual(3)
    expect(audios).toHaveLength(3) // um novo, uma vez só
    expect(live()).toHaveLength(2)
    expect(rig.channel()?.status).toBe('playing')
    for (const turn of rig.turns.slice(2)) expectExactTurn(turn, 10, 11)
  })

  it('volta agendada com o próximo fora da tolerância: avisa no console, numa linha', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rig = await playingVamp()
    await rig.at(13.9)
    const next = rig.next()!
    next.currentTime += 0.04 // 40 ms adiantado: ainda dentro dos 80 ms, a volta agenda
    await rig.until(() => rig.turns.length === 1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[GoStage\] repetir trecho: .+ ms/)
    expect(String(warn.mock.calls[0][0])).not.toContain('\n')
  })
})

describe('repetir trecho: estado inicial pelo ponto de entrada', () => {
  it('entrada na batida: com o ponto de entrada depois de vampEnd, nasce off, mesmo abrindo antes (no pré-rolo); antes dele, repete', async () => {
    const rig = await playingVamp()
    const beat = (startAt: number, id: string): FollowPlan => ({ kind: 'beat', exitAt: 0, crossfade: 1, startAt, preroll: 2, rate: 1, nextCueId: id })
    const late = rig.player.play({ ...vampCue, id: 'v2' }, { from: 'nenhum', crossfade: 1, plan: beat(15, 'v2') }) ?? ''
    const early = rig.player.play({ ...vampCue, id: 'v3' }, { from: 'nenhum', crossfade: 1, plan: beat(12, 'v3') }) ?? ''
    expect(rig.player.get(late)?.toInfo().vamp).toBe('off')
    expect(rig.player.get(early)?.toInfo().vamp).toBe('repeating')
  })
})
