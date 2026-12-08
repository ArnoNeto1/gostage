import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { PREVIEW_PREFIX } from '../src/audio/decisions'
import { AlignedEntry } from '../src/audio/alignedEntry'
import { DEFAULT_SETTINGS } from '../src/domain/defaults'
import { FakeAudio, audios, beat, installFakeAudio, removeFakeAudio, trackB, trackC } from './support/cuePlayerRig'
import { disposeLowerRigs, lowerRig } from './support/lowerRig'

// O motor dos passos do roteiro: o Volume do passo num disparo (`levelChannel`), o aviso de fim de cada disparo
// (acabou sozinho ou foi cortado por um comando: o Esperar pelo fim conta só o primeiro) e os canais vivos.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  AudioEngine.disposeInstance()
  disposeLowerRigs()
  removeFakeAudio()
  vi.useRealTimers()
})

/** O motor com o roteiro do teste: os comandos não precisam de AudioContext. */
function engineWith(player: unknown): AudioEngine {
  const engine = AudioEngine.get()
  engine.applySettings({ ...DEFAULT_SETTINGS, manualFadeOut: 1 })
  ;(engine as unknown as { cues: unknown }).cues = player
  return engine
}

describe('aviso de fim de cada disparo', () => {
  it('fim do corte: acabou sozinho (cut false), uma vez, fora do vigia', async () => {
    const rig = await lowerRig()
    rig.audio.ended = true
    rig.player.tick(rig.ctx.currentTime)
    expect(rig.channel()).toBeUndefined() // acabou no vigia...
    expect(rig.ended).toEqual([]) // ...mas o aviso vem depois dele
    await Promise.resolve()
    expect(rig.ended).toEqual([{ cueId: 'a', channelId: rig.id, cut: false }])
    await rig.run(1)
    expect(rig.ended).toHaveLength(1)
  })

  it('⏹ da linha (stopChannel) e Abaixar e parar (fadeOutChannel): cut true', async () => {
    const rig = await lowerRig()
    const b = await rig.play(trackB)
    const engine = engineWith(rig.player)
    engine.stopChannel(rig.id)
    engine.fadeOutChannel(b.id, 1)
    await rig.run(1.2)
    expect(rig.ended).toEqual([
      { cueId: 'a', channelId: rig.id, cut: true },
      { cueId: 'b', channelId: b.id, cut: true },
    ])
  })

  it('transição "Abaixar as anteriores" de outra faixa: a de antes sai com cut true', async () => {
    const rig = await lowerRig()
    const c = await rig.play({ ...trackC, transition: 'fadeOutOthers' })
    await rig.run(3)
    expect(rig.ended).toEqual([{ cueId: 'a', channelId: rig.id, cut: true }])
    // A emenda não é corte: a que sai na troca cruzada acaba sozinha.
    const b = await rig.play({ ...trackB, transition: 'crossfade', crossfadeDuration: 1 }, { from: c.id, crossfade: 1 })
    await rig.run(1.2)
    expect(rig.ended[1]).toEqual({ cueId: 'c', channelId: c.id, cut: false })
    expect(b.info()?.status).toBe('playing')
  })

  it('Abaixar e parar tudo e Parar tudo: cut true em todos', async () => {
    const rig = await lowerRig()
    const b = await rig.play(trackB)
    rig.player.fadeAll(1)
    await rig.run(1.2)
    const c = await rig.play(trackC)
    rig.player.stopAll()
    await rig.run(0.2)
    rig.player.stopCue('x') // nenhum
    expect(rig.ended).toEqual([
      { cueId: 'a', channelId: rig.id, cut: true },
      { cueId: 'b', channelId: b.id, cut: true },
      { cueId: 'c', channelId: c.id, cut: true },
    ])
  })

  it('Parar a faixa (stopCue) também é corte', async () => {
    const rig = await lowerRig()
    rig.player.stopCue('a')
    await rig.run(0.2)
    expect(rig.ended).toEqual([{ cueId: 'a', channelId: rig.id, cut: true }])
  })

  it('falha ao tocar: cut false', async () => {
    const rig = await lowerRig()
    vi.spyOn(FakeAudio.prototype, 'play').mockRejectedValueOnce(new Error('falhou'))
    const b = await rig.play(trackB)
    await rig.run(0.2)
    expect(rig.ended).toEqual([{ cueId: 'b', channelId: b.id, cut: false }])
  })
})

describe('Volume do passo (levelChannel)', () => {
  it('level 0,3 em 2 s: o ganho do Abaixar vai a 0,3 e a faixa segue tocando; info.lowered === "fundo"', async () => {
    const rig = await lowerRig()
    const engine = engineWith(rig.player)
    engine.levelChannel(rig.id, 0.3, 2, false)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    await rig.run(1.9)
    expect(rig.level()).toBeGreaterThan(0.31)
    await rig.run(0.2)
    expect(rig.level()).toBeCloseTo(0.3, 9)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    expect(rig.audio.paused).toBe(false)
  })

  it('level 1: a pausada pelo Abaixar sobe e retoma; a pausada pelo operador sobe e continua pausada', async () => {
    const rig = await lowerRig()
    const b = await rig.play(trackB)
    const engine = engineWith(rig.player)
    rig.channel()?.lower('pausa', 0.2, 1)
    b.channel()?.lower('mudo', 0.2, 1)
    await rig.run(1.2)
    b.channel()?.pause()
    await rig.run(0.2)
    expect([rig.info()?.status, b.info()?.status]).toEqual(['paused', 'paused'])
    engine.levelChannel(rig.id, 1, 2, false)
    engine.levelChannel(b.id, 1, 2, false)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    expect(b.info()).toMatchObject({ status: 'paused', lowered: null })
    await rig.run(2.2)
    expect(rig.level()).toBe(1)
    expect(b.lowering.value).toBe(1)
    expect(b.info()?.status).toBe('paused')
  })

  it('level 0 com stopAtZero: sai e acaba com cut true; sem stopAtZero: fica muda, lowered === "mudo", segue tocando', async () => {
    const rig = await lowerRig()
    const b = await rig.play(trackB)
    const engine = engineWith(rig.player)
    engine.levelChannel(rig.id, 0, 1, true)
    engine.levelChannel(b.id, 0, 1, false)
    expect(rig.info()?.status).toBe('fading')
    expect(b.info()).toMatchObject({ status: 'playing', lowered: 'mudo' })
    await rig.run(1.2)
    expect(rig.ended).toEqual([{ cueId: 'a', channelId: rig.id, cut: true }])
    expect(b.level()).toBe(0)
    expect(b.info()).toMatchObject({ status: 'playing', lowered: 'mudo' })
    expect(b.audio.paused).toBe(false)
  })
})

describe('liveChannels', () => {
  it('liveChannels não traz a prévia nas caixas nem a próxima escondida da troca pendente', async () => {
    const rig = await lowerRig()
    const engine = engineWith(rig.player)
    await rig.play({ ...trackC, id: `${PREVIEW_PREFIX}c` })
    rig.player.setFollowPlan(rig.id, beat)
    expect(await rig.watchAt(78)).toBe(1)
    const hidden = rig.player.play(trackB, { from: rig.id, crossfade: 3, plan: beat })
    expect(hidden).not.toBeNull()
    expect(rig.player.get(hidden ?? '')).toBeDefined()
    expect(engine.liveChannels().map((ch) => ch.id)).toEqual([rig.id])
  })

  it('sem motor: vazio', () => {
    expect(AudioEngine.get().liveChannels()).toEqual([])
  })
})

describe('troca na batida (A sai em 80 s, B prepara muda desde 78 s) e o aviso de fim', () => {
  /** A troca pendente: B escondida, aberta e já tocando muda. */
  async function pending() {
    const rig = await lowerRig()
    rig.player.setFollowPlan(rig.id, beat)
    expect(await rig.watchAt(78)).toBe(1)
    const idB = rig.player.play(trackB, { from: rig.id, crossfade: 3, plan: beat }) ?? ''
    await rig.watchAt(78.02)
    expect(rig.player.get(idB)?.status).toBe('playing')
    return { ...rig, idB, audioB: audios[audios.length - 1] }
  }

  it.each([
    ['⏹ na que sai (touch)', (rig: Awaited<ReturnType<typeof pending>>) => engineWith(rig.player).stopChannel(rig.id)],
    ['troca de seleção (arm)', (rig: Awaited<ReturnType<typeof pending>>) => rig.player.arm(trackC)],
    ['TOCAR manual de outra', (rig: Awaited<ReturnType<typeof pending>>) => void rig.player.play(trackC)],
    ['Abaixar e parar tudo', (rig: Awaited<ReturnType<typeof pending>>) => rig.player.fadeAll(1)],
    ['Parar tudo', (rig: Awaited<ReturnType<typeof pending>>) => rig.player.stopAll()],
  ])('troca desfeita por %s: a escondida acaba com cut true', async (_name, undo) => {
    const rig = await pending()
    undo(rig)
    await rig.run(1.2)
    expect(rig.player.get(rig.idB)).toBeUndefined()
    expect(rig.ended).toContainEqual({ cueId: 'b', channelId: rig.idB, cut: true })
  })

  it('arm e TOCAR com o alcance de outra lista (trocar de aba, TOCAR na Entrada, Esperar de outra lista): a troca segue', async () => {
    const rig = await pending()
    const otherList = (cueId: string): boolean => cueId === 'c'
    rig.player.arm(trackC, otherList)
    void rig.player.play(trackC, undefined, undefined, otherList)
    rig.audioB.currentTime = 5.97 // alinhada
    await rig.watchAt(79.97)
    expect(rig.committed).toEqual(['b'])
    expect(rig.ended).not.toContainEqual(expect.objectContaining({ channelId: rig.idB }))
  })

  it.each([
    ['arm', (rig: Awaited<ReturnType<typeof pending>>, sameList: (id: string) => boolean) => rig.player.arm(trackC, sameList)],
    ['TOCAR', (rig: Awaited<ReturnType<typeof pending>>, sameList: (id: string) => boolean) => void rig.player.play(trackC, undefined, undefined, sameList)],
  ])('%s com o alcance da mesma lista: a troca pendente é desfeita, como antes', async (_name, undo) => {
    const rig = await pending()
    undo(rig, (cueId) => cueId === 'b' || cueId === 'c')
    await rig.run(1.2)
    expect(rig.player.get(rig.idB)).toBeUndefined()
    expect(rig.ended).toContainEqual({ cueId: 'b', channelId: rig.idB, cut: true })
  })

  it('B saiu do evento (alcance aceita faixa desconhecida): o arm de outra desfaz a troca, cut true', async () => {
    const rig = await pending()
    const events = new Set(['a', 'c']) // B foi apagada do roteiro
    rig.player.arm(trackC, (cueId) => !events.has(cueId) || cueId === 'c')
    await rig.run(1.2)
    expect(rig.player.get(rig.idB)).toBeUndefined()
    expect(rig.ended).toContainEqual({ cueId: 'b', channelId: rig.idB, cut: true })
  })

  it('a entrada falha no vigia: a escondida para com cut true', async () => {
    const rig = await pending()
    vi.spyOn(AlignedEntry.prototype, 'tick').mockImplementationOnce(() => {
      throw new Error('falhou')
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await rig.watchAt(78.04)
    await rig.run(0.2)
    expect(rig.ended).toContainEqual({ cueId: 'b', channelId: rig.idB, cut: true })
  })

  it('confirmada: a que sai (A) acaba sozinha, cut false; B segue', async () => {
    const rig = await pending()
    rig.audioB.currentTime = 5.97 // alinhada
    await rig.watchAt(79.97)
    expect(rig.committed).toEqual(['b'])
    await rig.run(4)
    expect(rig.ended).toEqual([{ cueId: 'a', channelId: rig.id, cut: false }])
    expect(rig.player.get(rig.idB)?.status).toBe('playing')
  })
})

describe('Volume do passo inválido', () => {
  it.each([Number.NaN, -0.5, Number.POSITIVE_INFINITY])('level %s: não faz nada, nem com stopAtZero', async (level) => {
    const rig = await lowerRig()
    const engine = engineWith(rig.player)
    engine.levelChannel(rig.id, level, 1, true)
    engine.levelChannel(rig.id, level, 1, false)
    await rig.run(1.2)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    expect(rig.level()).toBe(1)
    expect(rig.ended).toEqual([])
  })
})
