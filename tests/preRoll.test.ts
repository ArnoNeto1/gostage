import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { Cue } from '../src/domain/types'
import {
  beat,
  flush,
  followBeat,
  gains,
  installFakeAudio,
  playingA,
  removeFakeAudio,
  trackB,
  trackC,
  type FakeParam,
} from './support/cuePlayerRig'

// Pré-rolo invisível: nas trocas alinhadas (na batida, corte na batida), a próxima (B) começa muda 2 s
// antes do ponto, mas a troca só vale no compromisso (as rampas agendadas, 45 ms antes de B soar). Até
// lá, B fica fora do que o motor mostra, e os comandos do operador desfazem a troca: B para sem som e A
// volta a poder emendar.

/** O envelope nunca saiu de 0: a faixa nunca soou. */
const silent = (param: FakeParam): boolean => param.value === 0 && param.ramps.every((ramp) => ramp.value === 0)

/** Espera o stop de um canal terminar (micro-fade de 20 ms + a folga de 30 ms do timer do canal). */
const afterStop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 80))

describe('pré-rolo invisível: a troca alinhada só vale no compromisso', () => {
  beforeEach(installFakeAudio)
  afterEach(() => {
    removeFakeAudio()
    vi.restoreAllMocks()
  })

  /**
   * A tocando com o plano na batida: o aviso sai em 78 s e B entra pendente (ainda parada). Com `withC`,
   * C também toca, disparada antes do aviso (`idC`).
   */
  async function preRoll(b: Cue = trackB, withC = false) {
    const rig = await playingA()
    const idC = withC ? (rig.player.play(trackC) ?? '') : ''
    await flush()
    rig.player.setFollowPlan(rig.id, beat)
    expect(await rig.watchAt(78)).toBe(1)
    const next = followBeat(rig.player, rig.id, b)
    await flush()
    return { ...rig, ...next, idC }
  }

  it('logo depois do aviso, B fica de fora; no compromisso ela aparece, a trava dela vale e o aviso vem uma vez', async () => {
    const { player, id, idB, audioB, watchAt, committed } = await preRoll()
    const shown = (): string[] => player.infos().map((ch) => ch.id)
    expect(shown()).toEqual([id])
    expect(player.activeCount()).toBe(1)
    expect(player.positionOf('b')).toBeNull()
    await watchAt(78.02) // B começa, muda
    expect(player.get(idB)?.status).toBe('playing')
    expect(shown()).toEqual([id])
    expect(player.activeCount()).toBe(1)
    expect(player.positionOf('b')).toBeNull()
    expect(committed).toEqual([])
    audioB.currentTime = 5.97 // alinhada
    await watchAt(79.97) // o compromisso: as rampas agendadas
    expect(shown()).toEqual([id, idB])
    expect(player.activeCount()).toBe(2)
    expect(player.positionOf('b')).not.toBeNull()
    expect(committed).toEqual(['b'])
    expect(player.play(trackB)).toBeNull() // a trava de 400 ms de B conta a partir do compromisso
    await watchAt(80)
    expect(committed).toEqual(['b'])
  })

  it('com uma terceira faixa tocando e B com "Fade Out Anterior", ela só abaixa no compromisso (A e B ficam na troca do plano)', async () => {
    const rig = await playingA()
    const created = gains.length
    const idC = rig.player.play(trackC) ?? ''
    await flush()
    const fadeC = gains[created].gain
    rig.player.setFollowPlan(rig.id, beat)
    expect(await rig.watchAt(78)).toBe(1)
    const { fadeB, audioB } = followBeat(rig.player, rig.id, { ...trackB, transition: 'fadeOutOthers' })
    await flush()
    await rig.watchAt(78.02)
    expect(rig.player.get(idC)?.status).toBe('playing')
    const rampsC = fadeC.ramps.length
    audioB.currentTime = 5.97
    await rig.watchAt(79.97)
    expect(rig.player.get(idC)?.status).toBe('fading')
    expect(fadeC.ramps.slice(rampsC)).toEqual([{ value: 0, time: 12 }]) // o Fade-Out dela (2 s), a partir de agora
    expect(rig.fadeA.ramps.at(-1)?.value).toBe(0)
    expect(rig.fadeA.ramps.at(-1)?.time).toBeCloseTo(13.03, 9) // A desce até t0 + 3 s, como o plano manda
    expect(fadeB.ramps.at(-1)).toEqual({ value: 1, time: rig.fadeA.ramps.at(-1)?.time })
  })

  it('TOCAR na própria B durante o pré-rolo toca na hora (a trava não foi gasta): a escondida para e só uma B aparece', async () => {
    const { player, idB, fadeB, watchAt, committed } = await preRoll()
    await watchAt(78.02)
    const manual = player.play(trackB)
    expect(manual).not.toBeNull()
    expect(player.get(idB)?.status).toBe('stopping')
    await flush()
    expect(player.infos().filter((ch) => ch.cueId === 'b').map((ch) => ch.id)).toEqual([manual])
    await afterStop()
    expect(player.get(idB)).toBeUndefined() // a escondida saiu dos canais
    await watchAt(79.97)
    expect(silent(fadeB)).toBe(true)
    expect(committed).toEqual([])
  })

  it('comando do operador em A no pré-rolo (touch): B para sem soar, A segue sem rampa nova e, ainda na janela, avisa de novo', async () => {
    const { player, id, idB, fadeA, fadeB, watchAt, due, committed } = await preRoll()
    await watchAt(78.02)
    expect(player.get(idB)?.status).toBe('playing')
    const rampsA = fadeA.ramps.length
    player.touch(id)
    expect(player.get(idB)?.status).toBe('stopping')
    expect(silent(fadeB)).toBe(true)
    expect(player.get(id)?.status).toBe('playing')
    expect(fadeA.ramps).toHaveLength(rampsA)
    await afterStop()
    expect(player.get(idB)).toBeUndefined()
    expect(await watchAt(78.1)).toBe(2)
    expect(due[1]).toEqual({ cueId: 'a', channelId: id, due: { crossfade: 3, plan: beat } })
    expect(committed).toEqual([])
  })

  it.each(['fadeAll', 'stopAll'] as const)('%s no pré-rolo: B para sem soar e a troca nunca é confirmada', async (command) => {
    const { player, idB, fadeB, watchAt, committed } = await preRoll()
    await watchAt(78.02)
    if (command === 'fadeAll') player.fadeAll(2)
    else player.stopAll()
    expect(player.get(idB)?.status).toBe('stopping')
    await afterStop()
    expect(player.get(idB)).toBeUndefined()
    await watchAt(79.97)
    expect(silent(fadeB)).toBe(true)
    expect(committed).toEqual([])
  })

  it('selecionar outra faixa no pré-rolo (arm de C) desfaz: B para sem soar', async () => {
    const { player, idB, fadeB, watchAt, committed } = await preRoll()
    await watchAt(78.02)
    player.arm(trackC)
    expect(player.get(idB)?.status).toBe('stopping')
    await afterStop()
    expect(player.get(idB)).toBeUndefined()
    await watchAt(79.97)
    expect(silent(fadeB)).toBe(true)
    expect(committed).toEqual([])
  })

  it('arm da própria B (a seleção continua nela) não desfaz: a troca é confirmada no ponto', async () => {
    const { player, idB, audioB, watchAt, committed } = await preRoll()
    await watchAt(78.02)
    player.arm(trackB)
    expect(player.get(idB)?.status).toBe('playing')
    audioB.currentTime = 5.97
    await watchAt(79.97)
    expect(committed).toEqual(['b'])
  })

  it('B com erro de mídia no pré-rolo: avisa, A segue e não é rearmada (um aviso de emenda só em 1 s de vigia)', async () => {
    const { player, id, idB, audioB, watchAt, due, committed, notices } = await preRoll()
    await watchAt(78.02) // B começa, muda
    audioB.dispatchEvent(new Event('error'))
    expect(player.get(idB)).toBeUndefined()
    expect(notices).toHaveLength(1)
    for (let step = 1; step <= 50; step++) await watchAt(78.02 + step * 0.02)
    expect(due).toHaveLength(1)
    expect(player.get(id)?.status).toBe('playing')
    expect(committed).toEqual([])
  })

  it.each(['erro de mídia', 'fim do arquivo'] as const)(
    'A some sozinha no pré-rolo (%s): B entra já, à vista, e esse é o compromisso',
    async (how) => {
      const { player, id, idB, fadeB, audioA, watchAt, committed } = await preRoll()
      await watchAt(78.02) // B começa, muda
      if (how === 'erro de mídia') audioA.dispatchEvent(new Event('error'))
      else audioA.ended = true
      await watchAt(78.04)
      expect(player.get(id)).toBeUndefined()
      expect(player.infos().map((ch) => [ch.id, ch.status])).toEqual([[idB, 'playing']])
      expect(committed).toEqual(['b'])
      expect(fadeB.ramps.at(-1)).toEqual({ value: 1, time: 13 }) // sobe já, na troca do plano (3 s)
    },
  )

  it('entrada que falha antes do compromisso: B para e sai dos canais (não fica escondida e muda), e A não é rearmada', async () => {
    const { player, id, idB, watchAt, committed } = await preRoll()
    await watchAt(78.02) // B começa, muda
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(player.get(id)!, 'readPosition').mockImplementation(() => {
      throw new Error('falha no vigia')
    })
    await watchAt(78.04)
    expect(error).toHaveBeenCalledTimes(1)
    expect(player.get(idB)?.status).toBe('stopping')
    await afterStop()
    expect(player.get(idB)).toBeUndefined()
    expect(await watchAt(78.06)).toBe(1) // ainda na janela, e nenhum aviso novo: A não foi rearmada
    expect(committed).toEqual([])
  })

  it('falha ao abaixar as outras no compromisso: o aviso de compromisso vem mesmo assim, e B segue alinhando', async () => {
    const rig = await playingA()
    const idC = rig.player.play(trackC) ?? ''
    await flush()
    rig.player.setFollowPlan(rig.id, beat)
    expect(await rig.watchAt(78)).toBe(1)
    const { idB, audioB } = followBeat(rig.player, rig.id, { ...trackB, transition: 'fadeOutOthers' })
    await flush()
    await rig.watchAt(78.02)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(rig.player.get(idC)!, 'fadeOut').mockImplementation(() => {
      throw new Error('falha ao abaixar')
    })
    audioB.currentTime = 5.95 // 20 ms atrasada
    await rig.watchAt(79.97) // o compromisso
    expect(rig.committed).toEqual(['b'])
    expect(rig.player.infos().map((ch) => ch.id)).toContain(idB)
    expect(audioB.playbackRate).toBe(1.1) // a entrada seguiu: empurrou B
    audioB.currentTime = 6
    await rig.watchAt(80)
    expect(audioB.playbackRate).toBe(1) // e a devolveu à velocidade normal
  })

  it('entrada que falha depois do compromisso com B empurrada: B segue tocando, à vista, na velocidade normal', async () => {
    const { player, id, idB, audioB, watchAt, committed } = await preRoll()
    await watchAt(78.02) // B começa, muda
    audioB.currentTime = 5.95 // 20 ms atrasada
    await watchAt(79.97) // o compromisso, e B empurrada a 1,1
    expect(committed).toEqual(['b'])
    expect(audioB.playbackRate).toBe(1.1)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(player.get(id)!, 'readPosition').mockImplementation(() => {
      throw new Error('falha no vigia')
    })
    await watchAt(79.99)
    expect(error).toHaveBeenCalledTimes(1)
    expect(audioB.playbackRate).toBe(1)
    expect(player.get(idB)?.status).toBe('playing')
  })

  it('abort que lança ao desfazer: a B dele para e sai dos canais, sem rearmar A, e a outra pendente também é desfeita', async () => {
    const { player, id, idB, idC, watchAt, committed } = await preRoll(trackB, true)
    const other = followBeat(player, idC, { ...trackB, id: 'd', name: 'D' }) // C → D, pendente e ainda por começar
    await flush()
    await watchAt(78.02) // B começa, muda
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(player.get(idB)!, 'stop').mockImplementationOnce(() => {
      throw new Error('falha ao parar')
    })
    player.arm(null) // a seleção foi para o fim do roteiro: desfaz as duas
    expect(error).toHaveBeenCalledTimes(1)
    expect(player.get(other.idB)).toBeUndefined()
    expect(player.get(idB)?.status).toBe('stopping')
    await afterStop()
    expect(player.get(idB)).toBeUndefined()
    expect(player.get(id)?.status).toBe('playing')
    expect(await watchAt(78.06)).toBe(1) // ainda na janela, e nenhum aviso novo: A não foi rearmada
    expect(committed).toEqual([])
  })

  it('comando do operador em outra faixa (touch em C) não desfaz a troca pendente de A: ela é confirmada no ponto', async () => {
    const { player, idB, idC, audioB, watchAt, committed } = await preRoll(trackB, true)
    await watchAt(78.02) // B começa, muda
    player.touch(idC)
    expect(player.get(idB)?.status).toBe('playing')
    audioB.currentTime = 5.97
    await watchAt(79.97)
    expect(committed).toEqual(['b'])
    expect(player.infos().map((ch) => ch.id)).toContain(idB)
  })

  it('sem a faixa que sai: a próxima entra já, à vista, e o compromisso também', async () => {
    const { player, committed } = await playingA()
    const { idB } = followBeat(player, 'ch-que-acabou')
    await flush()
    expect(player.infos().map((ch) => ch.id)).toContain(idB)
    expect(committed).toEqual(['b'])
  })
})

describe('AudioEngine: comando do operador num canal desfaz a troca pendente que sai dele', () => {
  afterEach(() => AudioEngine.disposeInstance())

  it('pausar, continuar, pular, Repetir, abaixar e parar passam pelo touch do roteiro; o volume não', () => {
    const engine = AudioEngine.get()
    const calls: string[] = []
    const channel = {
      pause: () => calls.push('pausar'),
      resume: () => calls.push('continuar'),
      seek: () => calls.push('pular'),
      setLoop: () => calls.push('Repetir'),
      fadeOut: () => calls.push('abaixar'),
      stop: () => calls.push('parar'),
      setVolume: () => calls.push('volume'),
    }
    const cues = { touch: (id: string) => calls.push(`touch ${id}`), get: () => channel, markCut: () => undefined, dispose: () => undefined }
    const internals = engine as unknown as { cues: unknown }
    internals.cues = cues
    engine.pauseChannel('ch1')
    engine.resumeChannel('ch1')
    engine.seekChannel('ch1', 3)
    engine.setChannelLoop('ch1', true)
    engine.fadeOutChannel('ch1', 2)
    engine.stopChannel('ch1')
    engine.setChannelVolume('ch1', 0.5)
    expect(calls).toEqual([
      'touch ch1',
      'pausar',
      'touch ch1',
      'continuar',
      'touch ch1',
      'pular',
      'touch ch1',
      'Repetir',
      'touch ch1',
      'abaixar',
      'touch ch1',
      'parar',
      'volume',
    ])
  })
})
