import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { PadPlayer } from '../src/audio/PadPlayer'
import { DEFAULT_SETTINGS, createPad } from '../src/domain/defaults'
import type { LowerMode, ProjectSettings } from '../src/domain/types'
import { audios, beat, FakeNode, installFakeAudio, removeFakeAudio, trackB } from './support/cuePlayerRig'
import { disposeLowerRigs, lowerRig, timedGains } from './support/lowerRig'
import { disposeVampRigs, expectExactTurn, playingVamp } from './support/vampRig'

// Abaixar sem parar com o resto do motor: a emenda (suspensa com a faixa muda ou pausada, normal no fundo), a
// troca na batida pendente, o Repetir trecho e o AudioEngine (o ajuste do evento, Abaixar tudo com os efeitos).
// Os três jeitos e o Subir num disparo: tests/lower.test.ts.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  AudioEngine.disposeInstance()
  disposeLowerRigs()
  disposeVampRigs()
  removeFakeAudio()
  vi.useRealTimers()
})

describe('Emendar na próxima com a faixa abaixada (A emenda faltando 6 s: em 94 s)', () => {
  it('fundo: a emenda avisa normal, no ponto', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('fundo', 0.2, 2.5)
    expect(await rig.watchAt(93.9)).toBe(0)
    expect(await rig.watchAt(94)).toBe(1)
    expect(rig.due[0].due).toEqual({ crossfade: 6, plan: null })
  })

  it('mudo: o vigia não avisa até o Subir; depois dele, avisa com o que falta', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('mudo', 0.2, 2.5)
    expect(await rig.watchAt(94)).toBe(0)
    expect(await rig.watchAt(96)).toBe(0)
    rig.channel()?.raise(2.5)
    expect(await rig.watchAt(96)).toBe(1)
    expect(rig.due[0].due.crossfade).toBeCloseTo(4, 9)
  })

  it('pausa: descendo ou pausada, não avisa; depois do Subir, avisa no ponto', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('pausa', 0.2, 2.5)
    expect(await rig.watchAt(94)).toBe(0) // ainda descendo
    await rig.run(2.6)
    expect(rig.info()?.status).toBe('paused')
    expect(await rig.watchAt(95)).toBe(0)
    rig.channel()?.raise(2.5)
    expect(await rig.watchAt(95)).toBe(1)
  })
})

describe('TOCAR de outra faixa com uma abaixada tocando', () => {
  it.each<LowerMode>(['fundo', 'mudo', 'pausa'])(
    '%s: a transição da nova vale como hoje: ela entra no volume normal e a abaixada sai dali até zero',
    async (mode) => {
      const rig = await lowerRig()
      rig.channel()?.lower(mode, 0.2, 2.5)
      await rig.run(3)
      const next = await rig.play({ ...trackB, transition: 'crossfade', crossfadeDuration: 2 })
      expect(next.info()).toMatchObject({ status: 'playing', lowered: null })
      await rig.run(2.2)
      expect(next.level()).toBeCloseTo(1, 9)
      expect(rig.channel()).toBeUndefined()
      expect(Math.max(...rig.samples.slice(150))).toBeLessThanOrEqual((mode === 'fundo' ? 0.2 : 0) + 1e-9)
    },
  )
})

describe('troca na batida pendente (A sai em 80 s, B prepara muda desde 78 s) com A abaixada', () => {
  async function pending() {
    const rig = await lowerRig()
    rig.player.setFollowPlan(rig.id, beat)
    expect(await rig.watchAt(78)).toBe(1)
    const created = timedGains.length
    const idB = rig.player.play(trackB, { from: rig.id, crossfade: 3, plan: beat }) ?? ''
    await rig.watchAt(78)
    const audioB = audios[audios.length - 1]
    const envelopeB = timedGains[created].gain
    return { ...rig, idB, audioB, envelopeB }
  }

  it.each<LowerMode>(['mudo', 'pausa'])('%s: a troca se desfaz, B para sem nunca soar', async (mode) => {
    const rig = await pending()
    await rig.watchAt(78.02)
    expect(rig.player.get(rig.idB)?.status).toBe('playing') // B começou, muda
    rig.channel()?.lower(mode, 0.2, 2.5)
    await rig.watchAt(78.04)
    expect(rig.player.get(rig.idB)?.status).toBe('stopping')
    await rig.run(0.2)
    expect(rig.player.get(rig.idB)).toBeUndefined()
    expect(rig.committed).toEqual([])
    expect(rig.envelopeB.valueAt(rig.ctx.currentTime + 10)).toBe(0)
  })

  it('fundo: a troca segue e é confirmada no ponto, como sempre', async () => {
    const rig = await pending()
    rig.channel()?.lower('fundo', 0.2, 2.5)
    await rig.watchAt(78.02)
    expect(rig.player.get(rig.idB)?.status).toBe('playing')
    rig.audioB.currentTime = 5.97 // alinhada
    await rig.watchAt(79.97)
    expect(rig.committed).toEqual(['b'])
    expect(rig.envelopeB.valueAt(rig.ctx.currentTime + 10)).toBe(1)
  })
})

describe('Repetir trecho com a faixa abaixada', () => {
  /** Os <audio> que estão tocando (fechados e pausados ficam de fora). */
  const sounding = (): unknown[] => audios.filter((audio) => !audio.paused)

  it.each<LowerMode>(['fundo', 'mudo'])('%s: a repetição segue, com as voltas exatas; Subir devolve o volume e ela continua repetindo', async (mode) => {
    const rig = await playingVamp()
    await rig.at(11)
    rig.channel()?.lower(mode, 0.2, 2.5)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: mode, vamp: 'repeating' })
    await rig.until(() => rig.turns.length === 2)
    for (const turn of rig.turns) expectExactTurn(turn)
    rig.channel()?.raise(2.5)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null, vamp: 'repeating' })
    await rig.until(() => rig.turns.length === 3)
    expectExactTurn(rig.turns[2])
  })

  it('pausa: a faixa pausa com a repetição pendente (o próximo fecha, nada toca); Subir retoma e as voltas seguem exatas', async () => {
    const rig = await playingVamp()
    await rig.at(10.5)
    rig.channel()?.lower('pausa', 0.2, 2.5)
    await rig.run(2.6)
    expect(rig.info()).toMatchObject({ status: 'paused', lowered: 'pausa', vamp: 'repeating' })
    expect(sounding()).toEqual([])
    const stopped = rig.position()
    await rig.run(1)
    expect(rig.position()).toBe(stopped)
    rig.channel()?.raise(2.5)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null, vamp: 'repeating' })
    await rig.until(() => rig.turns.length === 2)
    for (const turn of rig.turns) expectExactTurn(turn)
  })
})

const sources: FakeSource[] = []

/** Efeito de mentira: o bastante para o PadPlayer tocar e parar uma voz. */
class FakeSource extends FakeNode {
  onended: (() => void) | null = null
  stoppedAt: number | null = null
  constructor() {
    super()
    sources.push(this)
  }
  start(): void {}
  stop(when = 0): void {
    this.stoppedAt = when
  }
}

describe('AudioEngine: Abaixar e Subir pelo ajuste do evento', () => {
  /** O motor com o roteiro (e os efeitos) do teste: os comandos não precisam de AudioContext. */
  function engineWith(player: unknown, pads: PadPlayer | null, settings: Partial<ProjectSettings>): AudioEngine {
    const engine = AudioEngine.get()
    engine.applySettings({ ...DEFAULT_SETTINGS, ...settings })
    const parts = engine as unknown as { cues: unknown; pads: unknown }
    parts.cues = player
    parts.pads = pads
    return engine
  }

  it('Abaixar e Subir numa faixa: pelo jeito e pelo volume do fundo do ajuste, no tempo do botão Abaixar', async () => {
    const rig = await lowerRig()
    const engine = engineWith(rig.player, null, { lowerMode: 'fundo', lowerLevel: 0.35, manualFadeOut: 4 })
    engine.lowerChannel(rig.id)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    await rig.run(3.9)
    expect(rig.level()).toBeGreaterThan(0.36)
    await rig.run(0.2)
    expect(rig.level()).toBeCloseTo(0.35, 9)
    engine.raiseChannel(rig.id)
    await rig.run(3.9)
    expect(rig.level()).toBeLessThan(0.99)
    await rig.run(0.2)
    expect(rig.level()).toBe(1)
    expect(rig.info()?.lowered).toBeNull()
  })

  it('Abaixar tudo: as faixas abaixam pelo ajuste, no tempo do Abaixar tudo, e seguem tocando; os efeitos saem com fade e param', async () => {
    const rig = await lowerRig()
    const b = await rig.play(trackB)
    vi.stubGlobal('AudioBufferSourceNode', FakeSource)
    const pads = new PadPlayer(rig.ctx as unknown as AudioContext, new FakeNode() as unknown as AudioNode, () => undefined)
    pads.trigger(createPad('A', 0, { id: 'aplauso', assetId: 'x', loop: true, mode: 'toggle' }), { duration: 8 } as AudioBuffer)
    const effect = { source: sources[sources.length - 1], envelope: timedGains[timedGains.length - 1].gain }
    const engine = engineWith(rig.player, pads, { lowerMode: 'mudo', fadeAllDuration: 4, manualFadeOut: 1 })
    const now = rig.ctx.currentTime
    engine.lowerAll()
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'mudo' })
    expect(b.info()).toMatchObject({ status: 'playing', lowered: 'mudo' })
    expect(effect.envelope.valueAt(now + 4)).toBe(0) // o efeito sai no tempo do Abaixar tudo...
    expect(effect.source.stoppedAt).toBeCloseTo(now + 4.005, 9) // ...e para
    await rig.run(3.9)
    expect(rig.level()).toBeGreaterThan(0)
    await rig.run(0.2)
    expect([rig.level(), b.level()]).toEqual([0, 0])
    expect(rig.audio.paused).toBe(false)
    engine.raiseAll()
    expect([rig.info()?.lowered, b.info()?.lowered]).toEqual([null, null])
    await rig.run(4.1)
    expect([rig.level(), b.level()]).toEqual([1, 1])
  })

  it('Abaixar e parar tudo continua: tudo sai e para, como antes', async () => {
    const rig = await lowerRig()
    const engine = engineWith(rig.player, null, { fadeAllDuration: 2 })
    engine.fadeAll()
    expect(rig.info()?.status).toBe('fading')
    await rig.run(2.2)
    expect(rig.player.infos()).toEqual([])
  })
})
