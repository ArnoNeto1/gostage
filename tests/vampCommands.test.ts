import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowPlan } from '../src/audio/followPlan'
import { audios, holdSeeks, installFakeAudio, releaseSeeks, removeFakeAudio } from './support/cuePlayerRig'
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
  it('repetindo, o vigia não avisa; saindo, a faixa já segue reta: a emenda vale como numa faixa comum, no ponto e com a troca ajustada', async () => {
    const rig = await playingVamp(following)
    await rig.until(() => rig.turns.length === 2)
    await rig.run(1)
    expect(rig.due).toEqual([]) // o ponto da emenda (12,5 s) passou duas vezes, repetindo
    rig.channel()?.exitVamp()
    await rig.at(12.4)
    expect(rig.due).toEqual([])
    await rig.at(12.5)
    expect(rig.due).toHaveLength(1)
    expect(rig.due[0].plan).toBeNull()
    expect(rig.due[0].crossfade).toBeCloseTo(3.5, 1) // metade da região de 7 s, como sem o trecho
    await rig.until(() => rig.channel() === undefined, 5)
    expect(rig.due).toHaveLength(1)
  })

  it.each([
    ['dentro do trecho (12 s), saída antes dele: vale o plano, no ponto', 12, 10.5, true],
    ['dentro do trecho (12 s), saída depois dele: já passou, vale a emenda comum na hora', 12, 13, false],
    ['depois de vampEnd (15 s): vale o plano', 15, 10.5, true],
  ])('troca inteligente com o ponto %s', async (_name, exitAt, exitFrom, planned) => {
    const rig = await playingVamp(following)
    const plan: FollowPlan = { kind: 'phrase', exitAt, crossfade: 1, startAt: 2, preroll: 0, rate: 1, nextCueId: 'n' }
    rig.player.setFollowPlan(rig.id, plan)
    await rig.until(() => rig.turns.length === 1)
    await rig.at(exitFrom)
    expect(rig.due).toEqual([])
    rig.channel()?.exitVamp()
    await rig.until(() => rig.due.length > 0, 6)
    expect(rig.due[0].plan).toBe(planned ? plan : null)
    const at = rig.position() ?? 0
    if (planned) expect(at).toBeGreaterThanOrEqual(exitAt)
    else expect(at).toBeLessThan(exitFrom + 0.05)
  })

  it.each([
    [14, 2.5],
    [14.1, 2.55],
    [16, 3.5],
  ])('vampEnd 14 e Fim em %d s, com Emendar (6 s): uma emenda só, com a troca ajustada, e off antes da rampa do fim', async (trimOut, crossfade) => {
    const rig = await playingVamp({ ...following, trimOut })
    await rig.until(() => rig.turns.length === 1)
    rig.channel()?.exitVamp()
    await rig.until(() => rig.channel() === undefined, 8)
    expect(rig.due).toHaveLength(1)
    expect(rig.due[0].plan).toBeNull()
    expect(rig.due[0].crossfade).toBeCloseTo(crossfade, 1) // a metade da região, que cabe nos 6 s
    const states = rig.history.map((h) => h.vamp).filter((vamp) => vamp !== undefined)
    expect(states.at(-1)).toBe('off')
  })

  it('vampEnd no Fim e o TOCAR depois do ponto da emenda: avisa na hora, com o que falta', async () => {
    const rig = await playingVamp({ ...following, trimOut: 14 })
    await rig.until(() => rig.turns.length === 1)
    await rig.at(13.5)
    rig.channel()?.exitVamp()
    await rig.step()
    expect(rig.due).toHaveLength(1)
    expect(rig.due[0].crossfade).toBeCloseTo(14 - (rig.position() ?? 0), 1)
  })
})

describe('repetir trecho: busca de alinhamento interrompida', () => {
  it('pausar no meio de uma busca do próximo: o listener do seeked sai junto com ele', async () => {
    const rig = await playingVamp()
    await rig.until(() => rig.next() !== undefined && !rig.next()!.paused)
    const next = rig.next()!
    next.currentTime -= 0.3 // longe do alvo e ainda antes de vampEnd − 0,4: o próximo passo busca
    holdSeeks()
    const added = vi.spyOn(next, 'addEventListener')
    const removed = vi.spyOn(next, 'removeEventListener')
    await rig.step()
    const listener = added.mock.calls.find(([type]) => type === 'seeked')?.[1]
    expect(listener).toBeDefined()
    rig.channel()?.pause()
    expect(removed).toHaveBeenCalledWith('seeked', listener)
    releaseSeeks()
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
