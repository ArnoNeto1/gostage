import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { planMarkedPlay } from '../src/app/markedPlay'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const roteiro = (): Cue[] => [
  createCue({ id: 'a', name: 'A', assetId: 'x', transition: 'fadeOutOthers' }),
  createCue({ id: 'b', name: 'B', assetId: 'x', transition: 'fadeOutOthers' }),
  createCue({ id: 'c', name: 'C', assetId: 'x', transition: 'crossfade' }),
  createCue({ id: 'd', name: 'D', assetId: null }),
]

describe('tocar juntas: quem toca, em que ordem e com que transição', () => {
  it('toca as marcadas na ordem do roteiro, não na ordem em que foram marcadas', () => {
    expect(planMarkedPlay(roteiro(), new Set(['c', 'a']), null).play.map((c) => c.id)).toEqual(['a', 'c'])
  })

  it('só a primeira usa a transição dela; as outras entram por cima e não derrubam o grupo', () => {
    const plan = planMarkedPlay(roteiro(), new Set(['a', 'b', 'c']), null)
    expect(plan.play.map((c) => c.transition)).toEqual(['fadeOutOthers', 'overlap', 'overlap'])
  })

  it('não muda a faixa do roteiro: as que entram por cima saem como cópia', () => {
    const cues = roteiro()
    planMarkedPlay(cues, new Set(['a', 'b']), null)
    expect(cues[1].transition).toBe('fadeOutOthers')
  })

  it('a marcada sem áudio é pulada e as outras tocam', () => {
    const plan = planMarkedPlay(roteiro(), new Set(['a', 'c', 'd']), null)
    expect(plan.play.map((c) => c.id)).toEqual(['a', 'c'])
    expect(plan.skipped.map((c) => c.id)).toEqual(['d'])
  })

  it('a marcada de vídeo que falta neste computador é pulada, como a do passo a passo', () => {
    const cues = [
      createCue({ id: 'a', name: 'A', assetId: 'x' }),
      createCue({ id: 'v', name: 'V', assetId: null, video: { file: 'v.mp4', duration: 0 } }),
      createCue({ id: 'c', name: 'C', assetId: 'x' }),
    ]
    const media = (cue: Cue) => (cue.assetId !== null ? ('ready' as const) : ('missingVideo' as const))
    const plan = planMarkedPlay(cues, new Set(['a', 'v', 'c']), null, media)
    expect(plan.play.map((c) => c.id)).toEqual(['a', 'c'])
    expect(plan.skipped.map((c) => c.id)).toEqual(['v'])
  })

  it('com menos de duas marcadas no roteiro não toca nada (ids de outro evento não contam)', () => {
    expect(planMarkedPlay(roteiro(), new Set(['a']), null).play).toEqual([])
    expect(planMarkedPlay(roteiro(), new Set(['a', 'de-outro-evento']), null).play).toEqual([])
  })

  it('passos marcados não tocam nem contam', () => {
    const cues = [
      ...roteiro(),
      createCue({ id: 'v', name: 'Volume', step: { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true } }),
      createCue({ id: 'g', name: 'Tocar juntas', step: { kind: 'group', count: 2 } }),
    ]
    const alone = planMarkedPlay(cues, new Set(['a', 'v', 'g']), 'a')
    expect(alone).toEqual({ play: [], skipped: [], nextSelectedId: undefined })
    const plan = planMarkedPlay(cues, new Set(['a', 'b', 'v']), null)
    expect(plan.play.map((c) => c.id)).toEqual(['a', 'b'])
    expect(plan.skipped).toEqual([])
  })
})

describe('tocar juntas: a próxima do TOCAR', () => {
  it('se a próxima era uma das marcadas, pula para a faixa depois da última marcada', () => {
    expect(planMarkedPlay(roteiro(), new Set(['a', 'b']), 'a').nextSelectedId).toBe('c')
  })

  it('se a próxima não era marcada, não muda', () => {
    expect(planMarkedPlay(roteiro(), new Set(['a', 'b']), 'c').nextSelectedId).toBeUndefined()
  })

  it('se a última marcada é a última do roteiro, a próxima vira o fim do roteiro', () => {
    expect(planMarkedPlay(roteiro(), new Set(['c', 'd']), 'c').nextSelectedId).toBeNull()
  })
})

describe('tocar juntas: a ação', () => {
  let played: Array<[string, string]> = []

  // Relógio falso (como em controller.test.ts): a trava de 400 ms do TOCAR vale entre os testes.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['performance', 'Date'] })
  })

  afterAll(() => {
    vi.useRealTimers()
  })

  beforeEach(() => {
    vi.advanceTimersByTime(10_000) // sai da janela anti-toque-duplo do teste anterior
    played = []
    const engine = AudioEngine.get()
    vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
      played.push([cue.name, cue.transition])
      return `ch-${cue.id}`
    })
    vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
    vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
    useProjectStore.setState({ project: { ...createProject('Teste'), cues: roteiro() }, revision: 0 })
    useUiStore.setState({ selectedCueId: 'a', markedCueIds: [] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('toca as marcadas juntas, pula a próxima do TOCAR e limpa as marcas', () => {
    useUiStore.getState().toggleMarked('b')
    useUiStore.getState().toggleMarked('a')
    expect(controller.playMarked()).toBe(true)
    expect(played).toEqual([
      ['A', 'fadeOutOthers'],
      ['B', 'overlap'],
    ])
    expect(useUiStore.getState().selectedCueId).toBe('c')
    expect(useUiStore.getState().markedCueIds).toEqual([])
  })

  it('um segundo toque não repete o grupo', () => {
    useUiStore.getState().toggleMarked('a')
    useUiStore.getState().toggleMarked('b')
    controller.playMarked()
    expect(controller.playMarked()).toBe(false)
    expect(played).toHaveLength(2)
  })

  it('com uma marcada só não toca e mantém a marca', () => {
    useUiStore.getState().toggleMarked('a')
    expect(controller.playMarked()).toBe(false)
    expect(played).toEqual([])
    expect(useUiStore.getState().markedCueIds).toEqual(['a'])
  })

  it('avisa a marcada sem áudio e toca as outras', () => {
    useUiStore.getState().toggleMarked('a')
    useUiStore.getState().toggleMarked('c')
    useUiStore.getState().toggleMarked('d')
    expect(controller.playMarked()).toBe(true)
    expect(played.map(([name]) => name)).toEqual(['A', 'C'])
    expect(AudioEngine.get().notice).toHaveBeenCalledWith('warning', 'cue', '"D" não tem áudio e foi pulada', 'd')
  })

  it('um TOCAR logo depois do "Tocar juntas" não dispara por cima do grupo (mesma trava de 400 ms)', () => {
    useUiStore.getState().toggleMarked('a')
    useUiStore.getState().toggleMarked('b')
    expect(controller.playMarked()).toBe(true)
    vi.advanceTimersByTime(120)
    expect(controller.go()).toBe(false)
    expect(played.map(([name]) => name)).toEqual(['A', 'B'])
  })

  it('"Tocar juntas" logo depois de um TOCAR espera a trava e mantém as marcas', () => {
    controller.go()
    useUiStore.getState().toggleMarked('b')
    useUiStore.getState().toggleMarked('c')
    vi.advanceTimersByTime(120)
    expect(controller.playMarked()).toBe(false)
    expect(useUiStore.getState().markedCueIds).toEqual(['b', 'c'])
  })

  it('trocar de evento limpa as marcas', () => {
    const stop = controller.startSelectionSync()
    try {
      useUiStore.getState().toggleMarked('a')
      useUiStore.getState().toggleMarked('b')
      useProjectStore.setState({ project: { ...createProject('Outro'), cues: roteiro() }, revision: 0 })
      expect(useUiStore.getState().markedCueIds).toEqual([])
    } finally {
      stop()
    }
  })

  it('marcar de novo desmarca, e "Desmarcar" limpa todas', () => {
    useUiStore.getState().toggleMarked('a')
    useUiStore.getState().toggleMarked('a')
    expect(useUiStore.getState().markedCueIds).toEqual([])
    useUiStore.getState().toggleMarked('a')
    useUiStore.getState().toggleMarked('b')
    useUiStore.getState().clearMarked()
    expect(useUiStore.getState().markedCueIds).toEqual([])
  })
})
