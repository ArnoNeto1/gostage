import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { ChannelInfo, EngineSnapshot } from '../src/audio/types'
import { createCue, createProject } from '../src/domain/defaults'
import { DEFAULT_LIST_ID } from '../src/domain/lists'
import type { Cue } from '../src/domain/types'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useStepStore } from '../src/store/stepStore'
import { useUiStore } from '../src/store/uiStore'

// A Esperar de ponta a ponta: controlador de verdade, motor dublado (disparos, canais vivos, fim de disparo).

const engine = AudioEngine.get()
const selected = () => useUiStore.getState().selectedCueId
/** A espera da única lista do roteiro. */
const pending = () => useStepStore.getState().waits[DEFAULT_LIST_ID] ?? null
const done = (id: string): boolean => usePlaybackStore.getState().played[id] !== undefined

const music = (id: string): Cue => createCue({ id, name: id.toUpperCase(), assetId: 'x' })
const wait = (id: string, seconds: number, from: 'end' | 'start'): Cue =>
  createCue({ id, name: 'Esperar', step: { kind: 'wait', seconds, from } })
const channel = (id: string, cueId: string, extra: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id, cueId, name: cueId, status: 'playing', loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null, ...extra,
})

function load(cues: Cue[], selectedId: string): void {
  useProjectStore.setState({ project: { ...createProject('Teste'), cues }, revision: 0 })
  useUiStore.setState({ selectedCueId: selectedId })
}

let played: string[] = []
let live: ChannelInfo[] = []
/** Os canais que o TOCAR olha para sair do Repetir trecho. */
let sounding: ChannelInfo[] = []
let endHandler: ((cueId: string, channelId: string, cut: boolean) => void) | null = null
let stopSteps: () => void = () => undefined

/** O motor avisa que um disparo acabou (sozinho, ou cortado por um comando). */
function ended(channelId: string, cut = false): void {
  const ch = live.find((c) => c.id === channelId)
  live = live.filter((c) => c.id !== channelId)
  endHandler?.(ch?.cueId ?? '', channelId, cut)
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
})

afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.advanceTimersByTime(10_000) // sai da janela anti-toque-duplo do teste anterior
  played = []
  live = []
  sounding = []
  usePlaybackStore.getState().resetPlayed()
  vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
    played.push(cue.name)
    const id = `ch-${cue.id}-${played.length}`
    live.push(channel(id, cue.id))
    return id
  })
  vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
  vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
  vi.spyOn(engine, 'liveChannels').mockImplementation(() => live)
  vi.spyOn(engine, 'getSnapshot').mockImplementation(() => ({ channels: sounding }) as unknown as EngineSnapshot)
  vi.spyOn(engine, 'exitVamp').mockImplementation(() => undefined)
  vi.spyOn(engine, 'panic').mockImplementation(() => undefined)
  vi.spyOn(engine, 'fadeAll').mockImplementation(() => undefined)
  vi.spyOn(engine, 'setChannelEndHandler').mockImplementation((handler) => {
    endHandler = handler
  })
  stopSteps = controller.startSteps()
})

afterEach(() => {
  controller.cancelWait()
  stopSteps()
  vi.restoreAllMocks()
})

describe('Esperar no controlador', () => {
  it('TOCAR durante a espera toca a de baixo na hora e a espera acaba (sem segundo disparo)', () => {
    load([music('a'), wait('w', 5, 'end'), music('b'), music('c')], 'a')
    controller.go()
    ended('ch-a-1')
    expect(pending()).toMatchObject({ phase: 'count', targetId: 'b' })
    vi.advanceTimersByTime(2000)
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['A', 'B'])
    expect(selected()).toBe('c')
    expect(pending()).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(played).toEqual(['A', 'B'])
  })

  it('TOCAR 100 ms depois do disparo sozinho: barrado pela trava, toca uma linha só', () => {
    load([music('a'), wait('w', 5, 'start'), music('b'), music('c')], 'a')
    controller.go()
    vi.advanceTimersByTime(5000)
    expect(played).toEqual(['A', 'B'])
    expect(selected()).toBe('c')
    expect(done('w')).toBe(true)
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['A', 'B'])
    expect(selected()).toBe('c')
  })

  it('linha de cima com Repetir trecho: o TOCAR sai da repetição; a faixa acaba sozinha e então a espera conta', () => {
    load([music('a'), wait('w', 5, 'end'), music('b')], 'a')
    controller.go()
    sounding = [channel('ch-a-1', 'a', { vamp: 'repeating' })]
    vi.advanceTimersByTime(1000)
    expect(controller.go()).toBe(true)
    expect(engine.exitVamp).toHaveBeenCalledWith('ch-a-1')
    expect(played).toEqual(['A'])
    expect(pending()).toMatchObject({ phase: 'end', targetId: 'b' })
    sounding = [channel('ch-a-1', 'a', { vamp: 'exiting' })]
    vi.advanceTimersByTime(30_000) // a volta que toca vai até o fim do arquivo
    expect(played).toEqual(['A'])
    sounding = []
    ended('ch-a-1')
    vi.advanceTimersByTime(5000)
    expect(played).toEqual(['A', 'B'])
    expect(engine.exitVamp).toHaveBeenCalledOnce()
  })

  it('fim da espera com outra faixa no Repetir trecho: toca o alvo e não sai da repetição', () => {
    load([music('a'), wait('w', 5, 'start'), music('b')], 'a')
    controller.go()
    sounding = [channel('ch-x', 'x', { vamp: 'repeating', startedAt: 9e9 })]
    vi.advanceTimersByTime(5000)
    expect(played).toEqual(['A', 'B'])
    expect(engine.exitVamp).not.toHaveBeenCalled()
  })

  it('TOCAR que só saiu de uma repetição logo antes do fim da espera: a espera toca mesmo assim', () => {
    load([music('a'), wait('w', 5, 'start'), music('b'), music('c')], 'a')
    controller.go()
    sounding = [channel('ch-x', 'x', { vamp: 'repeating' })]
    vi.advanceTimersByTime(4800)
    controller.go() // só sai da repetição de X
    expect(engine.exitVamp).toHaveBeenCalledWith('ch-x')
    sounding = []
    vi.advanceTimersByTime(200)
    expect(played).toEqual(['A', 'B'])
    expect(selected()).toBe('c')
    // A trava foi renovada pelo disparo sozinho: um TOCAR logo depois continua barrado.
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['A', 'B'])
  })

  it('▶ numa música e o Tocar juntas das marcas não armam a Esperar de baixo', () => {
    load([music('a'), wait('w', 5, 'start'), music('b'), music('c')], 'b')
    controller.playNow(music('a'))
    expect(pending()).toBeNull()
    useUiStore.setState({ markedCueIds: ['a', 'c'] })
    controller.playMarked()
    expect(pending()).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(played).toEqual(['A', 'A', 'C'])
    expect(selected()).toBe('b')
  })

  it('Parar tudo e Abaixar e parar tudo cancelam a espera', () => {
    for (const stopAll of [controller.panic, controller.fadeAll]) {
      vi.advanceTimersByTime(1000)
      played = []
      load([music('a'), wait('w', 5, 'end'), music('b')], 'a')
      controller.go()
      ended('ch-a-1')
      expect(pending()).not.toBeNull()
      let seen: unknown = 'not called'
      const capture = (): void => {
        seen = pending()
      }
      vi.mocked(engine.panic).mockImplementation(capture)
      vi.mocked(engine.fadeAll).mockImplementation(capture)
      stopAll()
      expect(seen).toBeNull() // a espera acaba antes do motor parar tudo
      expect(pending()).toBeNull()
      vi.advanceTimersByTime(60_000)
      expect(played).toEqual(['A'])
      expect(selected()).toBe('b')
    }
  })

  it('trava gasta pelo "Tocar juntas" das marcas no mesmo instante: a espera cancela com aviso', () => {
    load([music('a'), wait('w', 5, 'start'), music('b'), music('c'), music('d')], 'a')
    controller.go()
    vi.advanceTimersByTime(4900)
    useUiStore.setState({ markedCueIds: ['c', 'd'] })
    controller.playMarked()
    expect(played).toEqual(['A', 'C', 'D'])
    vi.advanceTimersByTime(100)
    expect(played).toEqual(['A', 'C', 'D'])
    expect(pending()).toBeNull()
    expect(selected()).toBe('b')
    expect(engine.notice).toHaveBeenCalledWith('info', 'cue', 'A espera foi cancelada: outro disparo no mesmo instante')
    expect(done('w')).toBe(false)
  })

  it('o Cancelar, outra seleção, troca de evento e parar na mão cancelam pelo startSteps', () => {
    const cues = [music('a'), wait('w', 5, 'end'), music('b'), music('c')]
    const arm = (): void => {
      vi.advanceTimersByTime(1000)
      load(cues, 'a')
      controller.go()
      expect(pending()).not.toBeNull()
    }
    arm()
    controller.cancelWait()
    expect(pending()).toBeNull()
    arm()
    controller.selectCue('c')
    expect(pending()).toBeNull()
    arm()
    useProjectStore.setState({ project: { ...createProject('Outro'), cues }, revision: 0 })
    expect(pending()).toBeNull()
    arm()
    ended(live[live.length - 1].id, true) // ⏹ na faixa de cima
    expect(pending()).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(played).toEqual(['A', 'A', 'A', 'A'])
  })

  it('roteiro mudou e a espera saiu do lugar: cancela na hora pelo startSteps, com aviso', () => {
    load([music('a'), wait('w', 5, 'start'), music('b'), music('c')], 'a')
    controller.go()
    expect(pending()).toMatchObject({ phase: 'count', targetId: 'b' })
    const setCues = (cues: Cue[]): void => {
      const project = useProjectStore.getState().project
      if (project) useProjectStore.setState({ project: { ...project, cues } })
    }
    const [a, w, b, c] = useProjectStore.getState().project?.cues ?? []
    setCues([a, w, b, { ...c, name: 'C2' }]) // mudou outra linha: segue
    expect(pending()).not.toBeNull()
    setCues([a, w, music('n'), b, { ...c, name: 'C2' }]) // linha nova entre a Esperar e o alvo
    expect(pending()).toBeNull()
    expect(engine.notice).toHaveBeenCalledWith('info', 'cue', 'A espera foi cancelada: o roteiro mudou', undefined)
    vi.advanceTimersByTime(60_000)
    expect(played).toEqual(['A'])
  })
})
