import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowDue, FollowPlan } from '../src/audio/followPlan'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const engine = AudioEngine.get()
const selected = () => useUiStore.getState().selectedCueId

function loadCues(cues: Cue[]): void {
  useProjectStore.setState({ project: { ...createProject('Teste'), cues }, revision: 0 })
}

let played: string[] = []
let engineAccepts = true

// Relógio falso ligado uma vez só: precisa ser monotônico entre os testes (como o de verdade).
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['performance', 'Date'] })
})

afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.advanceTimersByTime(10_000) // sai da janela anti-toque-duplo do teste anterior
  played = []
  engineAccepts = true
  vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
    if (!engineAccepts) return null
    played.push(cue.name)
    return `ch-${cue.id}`
  })
  vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
  vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
  // As faixas emendam: o motor só avisa a emenda de faixa com a opção ligada (ou pela sequência).
  loadCues([
    createCue({ id: 'a', name: 'A', assetId: 'x', autoFollow: true }),
    createCue({ id: 'b', name: 'B', assetId: 'x', autoFollow: true }),
    createCue({ id: 'c', name: 'C', assetId: 'x', autoFollow: true }),
  ])
  useUiStore.setState({ selectedCueId: 'a' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GO', () => {
  it('dispara a cue selecionada e avança para a próxima', () => {
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })

  it('toque duplo em menos de 400 ms dispara UMA cue — não pula a seguinte', () => {
    controller.go()
    vi.advanceTimersByTime(120)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
    vi.advanceTimersByTime(400)
    controller.go()
    expect(played).toEqual(['A', 'B'])
    expect(selected()).toBe('c')
  })

  it('cue sem áudio é pulada com aviso (o evento não trava nela)', () => {
    loadCues([createCue({ id: 'a', name: 'A' }), createCue({ id: 'b', name: 'B', assetId: 'x' })])
    useUiStore.setState({ selectedCueId: 'a' })
    expect(controller.go()).toBe(false)
    expect(played).toEqual([])
    expect(engine.notice).toHaveBeenCalledOnce()
    expect(selected()).toBe('b')
  })

  it('depois da última cue a seleção vai para o fim do roteiro e o GO para de disparar', () => {
    useUiStore.setState({ selectedCueId: 'c' })
    controller.go()
    expect(played).toEqual(['C'])
    expect(selected()).toBeNull()
    vi.advanceTimersByTime(500)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['C'])
  })

  it('se o motor não disparar (ex.: áudio desligado), a seleção não avança', () => {
    engineAccepts = false
    expect(controller.go()).toBe(false)
    expect(selected()).toBe('a')
  })
})

describe('Desligar a sequência com a faixa tocando', () => {
  const plain = (crossfade: number): FollowDue => ({ crossfade, plan: null })

  it('a faixa sem emenda própria não emenda mais: o aviso que o motor guardou de quando ela começou é ignorado', () => {
    useProjectStore.getState().updateCue('a', { autoFollow: false })
    useProjectStore.getState().updateSettings({ sequenceFollow: true })
    useUiStore.setState({ selectedCueId: 'b' })
    useProjectStore.getState().updateSettings({ sequenceFollow: false }) // o operador desligou no meio da faixa
    expect(controller.followNext('a', 'ch-a', plain(6))).toBe(false)
    expect(played).toEqual([])
    expect(selected()).toBe('b')
  })

  it('a faixa com emenda própria continua emendando', () => {
    useProjectStore.getState().updateCue('a', { autoFollow: true })
    useUiStore.setState({ selectedCueId: 'b' })
    expect(controller.followNext('a', 'ch-a', plain(6))).toBe(true)
    expect(played).toEqual(['B'])
  })

  it('com a sequência ligada, a faixa sem emenda própria emenda', () => {
    useProjectStore.getState().updateCue('a', { autoFollow: false })
    useProjectStore.getState().updateSettings({ sequenceFollow: true })
    useUiStore.setState({ selectedCueId: 'b' })
    expect(controller.followNext('a', 'ch-a', plain(6))).toBe(true)
    expect(played).toEqual(['B'])
  })
})

describe('Emendar na próxima', () => {
  /** Aviso da emenda de hoje (sem plano): a troca dura `crossfade`. */
  const plain = (crossfade: number): FollowDue => ({ crossfade, plan: null })
  /** Troca na frase planejada para a faixa `nextCueId`. */
  const phraseFor = (nextCueId: string): FollowPlan => ({ kind: 'phrase', exitAt: 50, crossfade: 3, startAt: 2, preroll: 0, rate: 1, nextCueId })

  it('perto do fim, a seguinte entra sozinha em transição cruzada e a seleção avança', () => {
    useUiStore.setState({ selectedCueId: 'b' }) // depois do TOCAR em A, a próxima é B
    expect(controller.followNext('a', 'ch-a', plain(5))).toBe(true)
    expect(played).toEqual(['B'])
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { from: 'ch-a', crossfade: 5, plan: null })
    expect(selected()).toBe('c')
  })

  it('com a troca inteligente, o plano chega ao motor junto com a emenda', () => {
    useUiStore.setState({ selectedCueId: 'b' })
    const plan = phraseFor('b')
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan })).toBe(true)
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { from: 'ch-a', crossfade: 3, plan })
    expect(selected()).toBe('c')
  })

  it('plano feito para outra faixa (a próxima mudou depois dele): a próxima de agora entra sem plano', () => {
    loadCues([
      createCue({ id: 'a', name: 'A', assetId: 'x', autoFollow: true }),
      createCue({ id: 'c', name: 'C', assetId: 'x' }),
      createCue({ id: 'b', name: 'B', assetId: 'x' }),
    ])
    useUiStore.setState({ selectedCueId: 'c' }) // o operador pôs C depois de A
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan: phraseFor('b') })).toBe(true)
    expect(played).toEqual(['C'])
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'c' }), { from: 'ch-a', crossfade: 3, plan: null })
    expect(selected()).toBe('b')
  })

  it('não emenda se o operador mudou a próxima, nem depois da última faixa', () => {
    useUiStore.setState({ selectedCueId: 'c' })
    expect(controller.followNext('a', 'ch-a', plain(5))).toBe(false)
    useUiStore.setState({ selectedCueId: null })
    expect(controller.followNext('c', 'ch-c', plain(5))).toBe(false)
    expect(played).toEqual([])
  })

  it('TOCAR apertado junto com a emenda (com ou sem plano) não pula duas faixas', () => {
    controller.go()
    expect(controller.followNext('a', 'ch-a', plain(5))).toBe(false)
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan: phraseFor('b') })).toBe(false)
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })

  it('a emenda automática repassa ao roteiro o aviso inteiro do motor, com o plano', () => {
    const setHandler = vi.spyOn(engine, 'setFollowHandler')
    const stop = controller.startAutoFollow()
    try {
      useUiStore.setState({ selectedCueId: 'b' })
      const plan = phraseFor('b')
      setHandler.mock.calls[0][0]?.('a', 'ch-a', { crossfade: 3, plan })
      expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { from: 'ch-a', crossfade: 3, plan })
    } finally {
      stop()
    }
  })
})

describe('Pré-rolo invisível: a seleção anda no compromisso', () => {
  const beatFor = (nextCueId: string): FollowPlan => ({ kind: 'beat', exitAt: 50, crossfade: 3, startAt: 2, preroll: 1, rate: 1, nextCueId })

  it('followNext com plano alinhado: toca com o plano e a seleção fica na próxima', () => {
    useUiStore.setState({ selectedCueId: 'b' })
    const plan = beatFor('b')
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan })).toBe(true)
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { from: 'ch-a', crossfade: 3, plan })
    expect(selected()).toBe('b')
    expect(engine.armCue).not.toHaveBeenCalled()
  })

  it('um go() logo depois ainda dispara: a trava não foi consumida', () => {
    useUiStore.setState({ selectedCueId: 'b' })
    controller.followNext('a', 'ch-a', { crossfade: 3, plan: beatFor('b') })
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['B', 'B'])
  })

  it('followCommitted com a cue selecionada: a seleção vai para a seguinte e um go() em 400 ms é recusado', () => {
    useUiStore.setState({ selectedCueId: 'b' })
    controller.followCommitted('b')
    expect(selected()).toBe('c')
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false)
    expect(played).toEqual([])
  })

  it('followCommitted com a trava do TOCAR ocupada: o motor já confirmou, então a seleção anda mesmo assim', () => {
    expect(controller.go()).toBe(true) // A toca, a seleção vai para B e a trava fica ocupada
    controller.followCommitted('b')
    expect(selected()).toBe('c')
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false) // e um TOCAR logo depois continua recusado
    expect(played).toEqual(['A'])
  })

  it('followCommitted na última cue: a seleção vai para o fim do roteiro', () => {
    useUiStore.setState({ selectedCueId: 'c' })
    controller.followCommitted('c')
    expect(selected()).toBeNull()
  })

  it('followCommitted com outra cue selecionada: a seleção não muda', () => {
    useUiStore.setState({ selectedCueId: 'a' })
    controller.followCommitted('b')
    expect(selected()).toBe('a')
  })

  it('startAutoFollow liga os dois handlers e a função de parar desliga os dois', () => {
    const setHandler = vi.spyOn(engine, 'setFollowHandler')
    const setCommit = vi.spyOn(engine, 'setFollowCommitHandler')
    const stop = controller.startAutoFollow()
    expect(setCommit).toHaveBeenLastCalledWith(controller.followCommitted)
    stop()
    expect(setHandler).toHaveBeenLastCalledWith(null)
    expect(setCommit).toHaveBeenLastCalledWith(null)
  })
})

describe('pads pelo teclado', () => {
  it('a tecla dispara o pad daquele slot no banco à mostra', () => {
    const triggered: string[] = []
    vi.spyOn(engine, 'triggerPad').mockImplementation((pad) => {
      triggered.push(pad.name)
      return 'start'
    })
    useProjectStore.getState().setPad('A', 0, { name: 'Aplausos A', assetId: 'x' })
    useProjectStore.getState().setPad('B', 0, { name: 'Sino B', assetId: 'y' })
    useProjectStore.getState().setPad('A', 1, { name: 'Sem áudio' })

    useUiStore.setState({ padBank: 'A' })
    controller.dispatchKeyAction('pad:0')
    useUiStore.setState({ padBank: 'B' })
    controller.dispatchKeyAction('pad:0')
    controller.dispatchKeyAction('pad:5') // slot vazio: nada
    useUiStore.setState({ padBank: 'A' })
    controller.dispatchKeyAction('pad:1') // pad sem áudio: nada

    expect(triggered).toEqual(['Aplausos A', 'Sino B'])
  })

  it('as outras teclas chegam às ações certas', () => {
    controller.dispatchKeyAction('go')
    expect(played).toEqual(['A'])
    controller.dispatchKeyAction('selectPrev')
    expect(selected()).toBe('a')
  })

  it('Ctrl+P abre o Imprimir roteiro; com outra janela ou editor aberto, só é engolido', () => {
    useUiStore.setState({ dialog: null, editingCueId: null, editingPadId: null })
    controller.dispatchKeyAction('print')
    expect(useUiStore.getState().dialog).toBe('print')

    useUiStore.setState({ dialog: 'shortcuts' })
    controller.dispatchKeyAction('print')
    expect(useUiStore.getState().dialog).toBe('shortcuts')

    useUiStore.setState({ dialog: null, editingCueId: 'a' })
    expect(controller.openPrintSheet()).toBe(false)
    expect(useUiStore.getState().dialog).toBeNull()
    useUiStore.setState({ editingCueId: null })
  })
})

describe('seleção', () => {
  it('setas andam pela lista sem passar das pontas', () => {
    controller.selectRelative(1)
    expect(selected()).toBe('b')
    controller.selectRelative(1)
    controller.selectRelative(1)
    expect(selected()).toBe('c')
    controller.selectRelative(-1)
    expect(selected()).toBe('b')
  })

  it('a partir do fim do roteiro, seta para cima volta para a última cue', () => {
    useUiStore.setState({ selectedCueId: null })
    controller.selectRelative(-1)
    expect(selected()).toBe('c')
  })

  it('sincronização: abrir evento seleciona a 1ª cue; apagar a selecionada passa para a que ocupou o lugar', () => {
    const stop = controller.startSelectionSync()
    try {
      loadCues([createCue({ id: 'p', name: 'P', assetId: 'x' }), createCue({ id: 'q', name: 'Q', assetId: 'x' })])
      expect(selected()).toBe('p')
      useProjectStore.getState().removeCue('p')
      expect(selected()).toBe('q')
      useProjectStore.getState().removeCue('q')
      expect(selected()).toBeNull()
    } finally {
      stop()
    }
  })
})

describe('roteiro que emenda (chave do evento)', () => {
  const calls = (): Cue[] => vi.mocked(engine.playCue).mock.calls.map((call) => call[0])
  const sequenceOn = (): void => {
    const project = useProjectStore.getState().project!
    const on = { sequenceFollow: true, sequenceFollowSeconds: 9, sequenceSmartFollow: false }
    useProjectStore.setState({
      project: { ...project, settings: { ...project.settings, ...on }, lists: project.lists.map((l, i) => (i === 0 ? { ...l, ...on } : l)) },
    })
  }

  it('com a chave ligada, o motor recebe a emenda do roteiro em GO e TOCAR direto', () => {
    sequenceOn()
    controller.go()
    controller.playNow(useProjectStore.getState().project!.cues[2])
    expect(calls()).toHaveLength(2)
    for (const cue of calls()) expect(cue).toMatchObject({ autoFollow: true, autoFollowSeconds: 9, smartFollow: false })
  })

  it('com a chave ligada, Tocar juntas e a emenda automática também entregam a faixa efetiva', () => {
    sequenceOn()
    useUiStore.setState({ markedCueIds: ['a', 'b'], selectedCueId: 'c' })
    controller.playMarked()
    useUiStore.setState({ selectedCueId: 'c' })
    vi.advanceTimersByTime(500)
    controller.followNext('b', 'ch-b', { crossfade: 4, plan: null } as FollowDue)
    expect(calls().length).toBeGreaterThanOrEqual(3)
    for (const cue of calls()) expect(cue).toMatchObject({ autoFollow: true, autoFollowSeconds: 9 })
  })

  it('selecionar arma o motor com a faixa efetiva', () => {
    sequenceOn()
    controller.selectCue('b')
    expect(vi.mocked(engine.armCue).mock.calls.at(-1)![0]).toMatchObject({ id: 'b', autoFollow: true, autoFollowSeconds: 9 })
  })

  it('com a chave ligada, faixa com Repetir segue com a emenda dela', () => {
    sequenceOn()
    const project = useProjectStore.getState().project!
    const cues = project.cues.map((c, i) => (i === 0 ? { ...c, loop: true, autoFollow: false, autoFollowSeconds: 2 } : c))
    useProjectStore.setState({ project: { ...project, cues } })
    controller.playNow(useProjectStore.getState().project!.cues[0])
    expect(calls().at(-1)).toMatchObject({ loop: true, autoFollow: false, autoFollowSeconds: 2 })
  })

  it('com a chave desligada, o motor recebe a própria faixa, igual', () => {
    useProjectStore.getState().updateCue('a', { autoFollow: false })
    const cue = useProjectStore.getState().project!.cues[0]
    controller.go()
    expect(calls()[0]).toBe(cue)
    expect(calls()[0].autoFollow).toBe(false)
  })
})

describe('passos no TOCAR', () => {
  const volume = (id: string): Cue =>
    createCue({ id, name: 'Volume', step: { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true } })
  const lastArmed = (): Cue | null => vi.mocked(engine.armCue).mock.calls.at(-1)![0]

  it('emenda não entra num passo: followNext devolve false com um Volume logo abaixo', () => {
    loadCues([createCue({ id: 'a', name: 'A', assetId: 'x', autoFollow: true }), volume('v'), createCue({ id: 'b', name: 'B', assetId: 'x' })])
    useUiStore.setState({ selectedCueId: 'v' })
    expect(controller.followNext('a', 'ch-a', { crossfade: 5, plan: null })).toBe(false)
    expect(played).toEqual([])
    expect(selected()).toBe('v')
  })

  it('emenda não entra num Tocar juntas nem numa Esperar logo abaixo', () => {
    for (const below of [
      createCue({ id: 'v', name: 'Tocar juntas', step: { kind: 'group', count: 1 } }),
      createCue({ id: 'v', name: 'Esperar', step: { kind: 'wait', seconds: 5, from: 'end' } }),
    ]) {
      loadCues([createCue({ id: 'a', name: 'A', assetId: 'x', autoFollow: true }), below, createCue({ id: 'b', name: 'B', assetId: 'x' })])
      useUiStore.setState({ selectedCueId: 'v' })
      expect(controller.followNext('a', 'ch-a', { crossfade: 5, plan: null })).toBe(false)
      expect(played).toEqual([])
      expect(selected()).toBe('v')
    }
  })

  it('selecionar um Tocar juntas pré-arma a 1ª música do grupo; Volume e Esperar desarmam', () => {
    loadCues([
      createCue({ id: 'g', name: 'Tocar juntas', step: { kind: 'group', count: 3 } }),
      volume('v'),
      createCue({ id: 's', name: 'Sem áudio' }),
      createCue({ id: 'm', name: 'M', assetId: 'x' }),
      createCue({ id: 'w', name: 'Esperar', step: { kind: 'wait', seconds: 5, from: 'end' } }),
    ])
    controller.selectCue('g')
    expect(lastArmed()).toMatchObject({ id: 'm' })
    controller.selectCue('v')
    expect(lastArmed()).toBeNull()
    controller.selectCue('w')
    expect(lastArmed()).toBeNull()
    controller.selectCue('m')
    expect(lastArmed()).toMatchObject({ id: 'm' })
  })

  it('TOCAR num Volume executa e a seleção anda; toque duplo em 400 ms não executa a linha seguinte', () => {
    const level = vi.spyOn(engine, 'levelChannel').mockImplementation(() => undefined)
    vi.spyOn(engine, 'liveChannels').mockReturnValue([
      { id: 'ch-a', cueId: 'a', name: 'A', status: 'playing', loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null },
    ])
    loadCues([createCue({ id: 'a', name: 'A', assetId: 'x' }), volume('v'), createCue({ id: 'b', name: 'B', assetId: 'x' })])
    useUiStore.setState({ selectedCueId: 'v' })
    expect(controller.go()).toBe(true)
    expect(level).toHaveBeenCalledWith('ch-a', 0.3, 3, true)
    expect(selected()).toBe('b')
    expect(usePlaybackStore.getState().played.v).toBeTypeOf('number')
    vi.advanceTimersByTime(120)
    expect(controller.go()).toBe(false)
    expect(played).toEqual([])
    expect(selected()).toBe('b')
  })

  it('▶ de um Tocar juntas toca o grupo sem mexer na seleção', () => {
    loadCues([
      createCue({ id: 'g', name: 'Tocar juntas', step: { kind: 'group', count: 2 } }),
      createCue({ id: 'a', name: 'A', assetId: 'x', transition: 'fadeOutOthers' }),
      createCue({ id: 'b', name: 'B', assetId: 'x', transition: 'fadeOutOthers' }),
    ])
    useUiStore.setState({ selectedCueId: 'b' })
    controller.playStepNow('g')
    expect(played).toEqual(['A', 'B'])
    expect(vi.mocked(engine.playCue).mock.calls.map((c) => c[0].transition)).toEqual(['fadeOutOthers', 'overlap'])
    expect(selected()).toBe('b')
  })

  it('followCommitted anda com o canal da cue já confirmado', () => {
    vi.spyOn(engine, 'liveChannels').mockReturnValue([
      { id: 'ch-b', cueId: 'b', name: 'B', status: 'playing', loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null },
    ])
    useUiStore.setState({ selectedCueId: 'b' })
    controller.followCommitted('b')
    expect(selected()).toBe('c')
  })
})

describe('lowerOrRaiseAll: Abaixar tudo sempre baixa a sala primeiro', () => {
  const setChannels = (list: Array<[string, 'playing' | 'fading', 'fundo' | null]>): void => {
    const channels = list.map(([cueId, status, lowered]) => ({
      id: `ch-${cueId}`, cueId, name: cueId, status, loop: false, volume: 1, startedAt: 0,
      vamp: 'off', lowered,
    }))
    usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, channels } as never })
  }

  it('estado misto (uma abaixada, uma a 100%): abaixa', () => {
    const lower = vi.spyOn(engine, 'lowerAll').mockImplementation(() => undefined)
    const raise = vi.spyOn(engine, 'raiseAll').mockImplementation(() => undefined)
    setChannels([['a', 'playing', 'fundo'], ['b', 'playing', null]])
    controller.lowerOrRaiseAll()
    expect(lower).toHaveBeenCalledTimes(1)
    expect(raise).not.toHaveBeenCalled()
  })

  it('todas as que tocam abaixadas: sobe', () => {
    const lower = vi.spyOn(engine, 'lowerAll').mockImplementation(() => undefined)
    const raise = vi.spyOn(engine, 'raiseAll').mockImplementation(() => undefined)
    setChannels([['a', 'playing', 'fundo'], ['b', 'fading', null]])
    controller.lowerOrRaiseAll()
    expect(raise).toHaveBeenCalledTimes(1)
    expect(lower).not.toHaveBeenCalled()
  })
})
