import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowPlan } from '../src/audio/followPlan'
import { audios, installFakeAudio, removeFakeAudio } from './support/cuePlayerRig'
import { disposeVampRigs, expectExactTurn, playingVamp, vampCue } from './support/vampRig'

// Repetir trecho: os comandos do operador no meio da repetição (pausar, buscar, abaixar, parar, Repetir) e a
// emenda, no motor de verdade. Nenhum segmento fica tocando escondido nem mudo para sempre. A volta exata e
// a saída: tests/vampTurn.test.ts.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  disposeVampRigs()
  removeFakeAudio()
  vi.useRealTimers()
})

/** Os <audio> que estão tocando (fechados e pausados ficam de fora). */
const sounding = (): unknown[] => audios.filter((audio) => !audio.paused)

/** A faixa com trecho, Fim em 16 s e "Emendar na próxima" (6 s): sem o trecho, a emenda avisaria em 12,5 s. */
const following = { ...vampCue, trimOut: 16, autoFollow: true, autoFollowSeconds: 6 }

describe('repetir trecho: pausar e retomar', () => {
  it('com o próximo aberto: ele fecha, o estado fica e, ao retomar, a volta se refaz exata', async () => {
    const rig = await playingVamp()
    await rig.at(12.5)
    const opened = rig.next()!
    rig.channel()?.pause()
    expect(opened.closed).toBe(true)
    expect(rig.info()?.vamp).toBe('repeating')
    await rig.run(0.5)
    expect(sounding()).toEqual([])
    const stopped = rig.position()
    await rig.run(1)
    expect(rig.position()).toBe(stopped)
    rig.channel()?.resume()
    await rig.until(() => rig.turns.length === 1)
    expect(rig.turns[0].fresh).not.toBe(opened)
    expectExactTurn(rig.turns[0])
  })

  it('na passagem agendada: nada fica tocando escondido; o estado fica e, ao retomar, segue repetindo', async () => {
    const rig = await playingVamp()
    await rig.until(() => rig.turns.length === 1)
    rig.channel()?.pause()
    await rig.run(0.5)
    expect(sounding()).toEqual([])
    expect(rig.turns[0].old.closed).toBe(true)
    expect(rig.info()?.vamp).toBe('repeating')
    rig.channel()?.resume()
    await rig.run(4.2)
    expect(rig.turns).toHaveLength(2)
    expectExactTurn(rig.turns[1])
  })
})

describe('repetir trecho: buscar', () => {
  it('para antes de vampEnd: continua repetindo, o próximo já aberto fecha e a volta se refaz exata', async () => {
    const rig = await playingVamp()
    await rig.at(13.6)
    const opened = rig.next()!
    expect(opened.paused).toBe(false) // tocando mudo
    rig.channel()?.seek(12)
    expect(opened.closed).toBe(true)
    expect(rig.info()?.vamp).toBe('repeating')
    await rig.until(() => rig.turns.length === 1)
    expect(rig.turns[0].fresh).not.toBe(opened)
    expectExactTurn(rig.turns[0])
  })

  it.each([20, 14])('para %d s (depois de vampEnd, ou nele): a repetição acaba e a faixa segue de lá', async (target) => {
    const rig = await playingVamp()
    await rig.at(13.6)
    const opened = rig.next()!
    rig.channel()?.seek(target)
    expect(rig.info()?.vamp).toBe('off')
    expect(opened.closed).toBe(true)
    await rig.run(5)
    expect(rig.turns).toHaveLength(0)
    expect(rig.position()).toBeGreaterThan(target + 4.5)
  })

  it('saindo, buscar para antes de vampEnd não volta a repetir: passa de vampEnd e vai a off', async () => {
    const rig = await playingVamp()
    await rig.at(11)
    rig.channel()?.exitVamp()
    rig.channel()?.seek(10.5)
    expect(rig.info()?.vamp).toBe('exiting')
    await rig.run(4)
    expect(rig.turns).toHaveLength(0)
    expect(rig.info()?.vamp).toBe('off')
  })
})

describe('repetir trecho: abaixar e parar', () => {
  it.each(['o botão Abaixar', 'Abaixar tudo'])(
    '%s com o próximo tocando mudo: ele fecha, a repetição acaba e o canal sai como hoje, sem segmento aberto',
    async (how) => {
      const rig = await playingVamp()
      await rig.at(13.6)
      const opened = rig.next()!
      if (how === 'o botão Abaixar') rig.channel()?.fadeOut(2)
      else rig.player.fadeAll(2)
      expect(opened.closed).toBe(true)
      expect(rig.info()?.vamp).toBe('off')
      await rig.until(() => rig.channel() === undefined, 5)
      expect(rig.turns).toHaveLength(0)
      expect(audios.every((audio) => audio.closed)).toBe(true)
    },
  )

  it.each([
    ['o botão Parar', 'com o próximo tocando mudo'],
    ['o botão Parar', 'na passagem agendada'],
    ['Parar tudo', 'com o próximo tocando mudo'],
    ['Parar tudo', 'na passagem agendada'],
  ])('%s %s: o canal sai e todos os segmentos fecham', async (command, moment) => {
    const rig = await playingVamp()
    if (moment === 'na passagem agendada') await rig.until(() => rig.turns.length === 1)
    else await rig.at(13.6)
    if (command === 'o botão Parar') rig.channel()?.stop()
    else rig.player.stopAll()
    expect(rig.info()?.vamp).toBe('off')
    await rig.run(0.2)
    expect(rig.channel()).toBeUndefined()
    expect(audios.every((audio) => audio.closed)).toBe(true)
  })

  it('ligar o Repetir no meio da repetição do trecho: o trecho desliga (o próximo fecha) e o Repetir assume', async () => {
    const rig = await playingVamp()
    await rig.at(13.6)
    const opened = rig.next()!
    rig.channel()?.setLoop(true)
    expect(rig.info()).toMatchObject({ loop: true, vamp: 'off' })
    expect(opened.closed).toBe(true)
    await rig.run(1)
    expect(rig.turns).toHaveLength(0)
    expect(rig.position()).toBeGreaterThan(14.5)
  })
})

describe('repetir trecho: emendar na próxima', () => {
  it('enquanto repete (e saindo) o vigia não avisa; depois da saída, a emenda comum avisa na hora', async () => {
    const rig = await playingVamp(following)
    await rig.until(() => rig.turns.length === 2)
    await rig.run(1)
    expect(rig.due).toEqual([])
    rig.channel()?.exitVamp()
    await rig.at(13.9)
    expect(rig.due).toEqual([])
    await rig.at(14)
    expect(rig.due).toHaveLength(1)
    expect(rig.due[0].plan).toBeNull()
    expect(rig.due[0].crossfade).toBeCloseTo(2, 1) // o que falta até o Fim
  })

  it.each([
    ['dentro do trecho (12 s): já passou na saída, vale a emenda comum', 12, false],
    ['depois de vampEnd (15 s): vale o plano', 15, true],
  ])('troca inteligente com o ponto %s', async (_name, exitAt, planned) => {
    const rig = await playingVamp(following)
    const plan: FollowPlan = { kind: 'phrase', exitAt, crossfade: 1, startAt: 2, preroll: 0, rate: 1, nextCueId: 'n' }
    rig.player.setFollowPlan(rig.id, plan)
    await rig.until(() => rig.turns.length === 1)
    expect(rig.due).toEqual([])
    rig.channel()?.exitVamp()
    await rig.until(() => rig.due.length > 0, 6)
    expect(rig.due[0].plan).toBe(planned ? plan : null)
    const at = rig.position() ?? 0
    if (planned) expect(at).toBeGreaterThanOrEqual(15)
    else expect(at).toBeLessThan(14.1)
  })
})

describe('AudioEngine: o TOCAR sai da repetição pelos comandos de canal', () => {
  afterEach(() => AudioEngine.disposeInstance())

  it('exitVamp chega ao canal e não desfaz a troca pendente que sai dele (não é um toque nele)', () => {
    const engine = AudioEngine.get()
    const calls: string[] = []
    const cues = {
      touch: (id: string) => calls.push(`touch ${id}`),
      get: () => ({ exitVamp: () => calls.push('sair') }),
      dispose: () => undefined,
    }
    ;(engine as unknown as { cues: unknown }).cues = cues
    engine.exitVamp('ch1')
    expect(calls).toEqual(['sair'])
  })
})
