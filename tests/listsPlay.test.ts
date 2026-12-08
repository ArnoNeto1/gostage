import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowDue } from '../src/audio/followPlan'
import type { ChannelInfo, EngineSnapshot } from '../src/audio/types'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue, CueList } from '../src/domain/types'
import { useProjectStore } from '../src/store/projectStore'
import { useStepStore } from '../src/store/stepStore'
import { selectedIn, useUiStore } from '../src/store/uiStore'

// Várias listas no TOCAR: cada lista com a sua próxima, a emenda dentro da lista da faixa (com a aba
// aberta ou não), o recomeçar e a Esperar que segue contando com outra aba aberta.

const engine = AudioEngine.get()
const selected = (): string | null => useUiStore.getState().selectedCueId
const selectionOf = (listId: string): string | null => selectedIn(useUiStore.getState(), listId)
const pending = (listId = 'festa') => useStepStore.getState().waits[listId] ?? null
const plain: FollowDue = { crossfade: 4, plan: null }

const music = (id: string, listId: string, extra: Partial<Cue> = {}): Cue =>
  createCue({ id, name: id.toUpperCase(), assetId: 'x', listId, ...extra })
const list = (id: string, extra: Partial<CueList> = {}): CueList => ({
  id, name: id, sequenceFollow: false, sequenceFollowSeconds: 6, sequenceSmartFollow: false, loop: false, ...extra,
})

function load(lists: CueList[], cues: Cue[]): void {
  useProjectStore.setState({ project: { ...createProject('Teste'), lists, cues }, revision: 0 })
}

let played: string[] = []
let live: ChannelInfo[] = []
let stops: Array<() => void> = []

/** Todos os métodos do motor, para conferir que trocar de aba só chama o `armCue`. */
function spyEveryEngineMethod(): string[] {
  const calls: string[] = []
  for (let proto = Object.getPrototypeOf(engine); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor' || typeof (engine as never)[name] !== 'function') continue
      const current = (engine as unknown as Record<string, (...args: unknown[]) => unknown>)[name]
      // Já dublado (playCue, armCue…): segue com o dublê de antes; senão, com o método de verdade.
      const original = vi.isMockFunction(current) ? (current.getMockImplementation() ?? (() => undefined)) : current
      vi.spyOn(engine as unknown as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation((...args: unknown[]) => {
        calls.push(name)
        return original.apply(engine, args)
      })
    }
  }
  return calls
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
  vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
    played.push(cue.name)
    const id = `ch-${cue.id}-${played.length}`
    live.push({ id, cueId: cue.id, name: cue.name, status: 'playing', loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null })
    return id
  })
  vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
  vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
  vi.spyOn(engine, 'liveChannels').mockImplementation(() => live)
  vi.spyOn(engine, 'getSnapshot').mockImplementation(() => ({ channels: [] }) as unknown as EngineSnapshot)
  vi.spyOn(engine, 'setChannelEndHandler').mockImplementation(() => undefined)
  useUiStore.setState({ activeListId: 'entrada', listSelection: {}, selectedCueId: null, markedCueIds: [] })
  stops = [controller.startSelectionSync(), controller.startSteps()]
})

afterEach(() => {
  controller.cancelWait()
  for (const stop of stops) stop()
  vi.restoreAllMocks()
})

describe('TOCAR por lista', () => {
  it('cada lista guarda a sua próxima; trocar de aba muda o que o TOCAR dispara e não chama nada no motor além do armCue', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa'), music('f2', 'festa')])
    expect(useUiStore.getState().activeListId).toBe('entrada')
    expect(selected()).toBe('e1')
    expect(selectionOf('festa')).toBe('f1')
    controller.selectCue('e2')

    const calls = spyEveryEngineMethod()
    controller.setActiveList('festa')
    expect(selected()).toBe('f1')
    expect(calls).toEqual(['armCue'])
    expect(engine.armCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'f1' }), expect.any(Function))
    controller.setActiveList('entrada')
    expect(selected()).toBe('e2')
    expect(calls).toEqual(['armCue', 'armCue'])
    vi.restoreAllMocks()

    vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
      played.push(cue.name)
      return `ch-${cue.id}`
    })
    vi.spyOn(engine, 'getSnapshot').mockImplementation(() => ({ channels: [] }) as unknown as EngineSnapshot)
    vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['E2'])
    expect(selected()).toBeNull()
    expect(selectionOf('festa')).toBe('f1')
  })

  it('a Festa emenda com a aba da Entrada aberta: entra a próxima da Festa e a seleção da Festa anda; a da Entrada não muda', () => {
    const auto = { autoFollow: true }
    load(
      [list('entrada'), list('festa')],
      [music('e1', 'entrada'), music('f1', 'festa', auto), music('e2', 'entrada'), music('f2', 'festa', auto), music('f3', 'festa', auto)],
    )
    controller.selectCue('f2', 'festa')
    vi.mocked(engine.armCue).mockClear()
    expect(controller.followNext('f1', 'ch-f1', plain)).toBe(true)
    expect(played).toEqual(['F2'])
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'f2' }), { from: 'ch-f1', crossfade: 4, plan: null })
    expect(selectionOf('festa')).toBe('f3')
    expect(selected()).toBe('e1')
    // A aba aberta é a Entrada: o motor segue armado com a próxima dela.
    expect(engine.armCue).not.toHaveBeenCalled()
  })

  it('a emenda não pula para a outra lista: a próxima é a linha seguinte da própria lista', () => {
    load([list('entrada'), list('festa')], [music('f1', 'festa', { autoFollow: true }), music('e1', 'entrada'), music('f2', 'festa')])
    useUiStore.setState({ activeListId: 'festa', selectedCueId: 'f2' })
    expect(controller.followNext('f1', 'ch-f1', plain)).toBe(true)
    expect(played).toEqual(['F2'])
  })
})

describe('Recomeçar do início ao terminar', () => {
  const loopOn = { sequenceFollow: true, loop: true }

  it('recomeçar: última música da lista emenda na primeira música com áudio (pula passo no topo); seleção volta ao começo', () => {
    const volume = createCue({ id: 'v', name: 'Volume', listId: 'festa', step: { kind: 'volume', target: null, level: 0.5, seconds: 1, stopAtZero: false } })
    load(
      [list('entrada'), list('festa', loopOn)],
      [music('e1', 'entrada'), volume, music('m0', 'festa', { assetId: null }), music('m1', 'festa'), music('m2', 'festa')],
    )
    controller.selectCue(null, 'festa') // a última já tocou: a Festa está no fim
    expect(controller.followNext('m2', 'ch-m2', plain)).toBe(true)
    expect(played).toEqual(['M1'])
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'm1' }), { from: 'ch-m2', crossfade: 4, plan: null })
    expect(selectionOf('festa')).toBe('m2')
    expect(selected()).toBe('e1')
  })

  it('recomeçar numa lista de 1 faixa: emenda nela mesma; sem loop, a última não emenda', () => {
    load([list('entrada'), list('festa', loopOn)], [music('e1', 'entrada'), music('solo', 'festa')])
    controller.selectCue(null, 'festa')
    expect(controller.followNext('solo', 'ch-solo-0', plain)).toBe(true)
    expect(played).toEqual(['SOLO'])
    // Depois da última, a próxima volta a ser a primeira música (aqui, ela mesma).
    expect(selectionOf('festa')).toBe('solo')
    vi.advanceTimersByTime(500)
    expect(controller.followNext('solo', 'ch-solo-1', plain)).toBe(true)
    expect(played).toEqual(['SOLO', 'SOLO'])

    vi.advanceTimersByTime(500)
    useProjectStore.getState().updateList('festa', { loop: false })
    expect(controller.followNext('solo', 'ch-solo-2', plain)).toBe(false)
    // Recomeçar sem a sequência ligada não faz nada.
    useProjectStore.getState().updateList('festa', { loop: true, sequenceFollow: false })
    expect(controller.followNext('solo', 'ch-solo-2', plain)).toBe(false)
    expect(played).toEqual(['SOLO', 'SOLO'])
  })

  it('o operador escolheu outra próxima na lista: a última não recomeça', () => {
    load([list('festa', loopOn)], [music('m1', 'festa'), music('m2', 'festa'), music('m3', 'festa')])
    controller.selectCue('m2', 'festa')
    expect(controller.followNext('m3', 'ch-m3', plain)).toBe(false)
    expect(played).toEqual([])
  })
})

describe('listas mudando com som tocando', () => {
  it('excluir a lista tocando: a espera pendente dela cancela; a aba vai para a primeira lista; o motor não recebe stop', () => {
    const wait = createCue({ id: 'w', name: 'Esperar', listId: 'festa', step: { kind: 'wait', seconds: 5, from: 'start' } })
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('f1', 'festa'), wait, music('f2', 'festa')])
    controller.setActiveList('festa')
    expect(controller.go()).toBe(true)
    expect(pending()).toMatchObject({ listId: 'festa', targetId: 'f2' })

    const calls = spyEveryEngineMethod()
    expect(useProjectStore.getState().removeList('festa')).toBe(true)
    expect(pending()).toBeNull()
    expect(useUiStore.getState().activeListId).toBe('entrada')
    expect(selected()).toBe('e1')
    expect(selectionOf('festa')).toBeNull()
    expect(calls.filter((name) => /stop|fade|panic|lower|exit/i.test(name))).toEqual([])
    // O aviso sai sempre, venha antes a troca de aba (seleção) ou a mudança do roteiro.
    expect(vi.mocked(engine.notice).mock.calls).toContainEqual(['info', 'cue', 'A espera foi cancelada: o roteiro mudou', undefined])
    vi.advanceTimersByTime(10_000)
    expect(played).toEqual(['F1'])
  })

  it('faixa movida que era a próxima da origem: a próxima da origem vai para a linha seguinte', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('e3', 'entrada'), music('f1', 'festa')])
    controller.selectCue('e2')
    useProjectStore.getState().moveCueToList('e2', 'festa')
    expect(selected()).toBe('e3')
    expect(selectionOf('festa')).toBe('f1')
  })

  it('a última faixa movida era a próxima da origem: a origem vai para o fim', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa')])
    controller.selectCue('e2')
    useProjectStore.getState().moveCueToList('e2', 'festa')
    expect(selected()).toBeNull()
  })

  it('trocar de evento: a aba volta à primeira lista e cada lista seleciona a sua primeira linha', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('f1', 'festa')])
    controller.setActiveList('festa')
    load([list('a'), list('b')], [music('a1', 'a'), music('b1', 'b'), music('b2', 'b')])
    expect(useUiStore.getState().activeListId).toBe('a')
    expect(selected()).toBe('a1')
    expect(selectionOf('b')).toBe('b1')
  })

  it('trocar de aba limpa as marcas do Tocar juntas', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa')])
    useUiStore.getState().toggleMarked('e1')
    controller.setActiveList('festa')
    expect(useUiStore.getState().markedCueIds).toEqual([])
  })
})

describe('trava e Esperar com várias abas', () => {
  it('TOCAR logo depois de trocar de aba dispara a próxima da aba nova; toque duplo em 400 ms não dispara a da anterior', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa'), music('f2', 'festa')])
    expect(controller.go()).toBe(true)
    controller.setActiveList('festa')
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['E1'])
    vi.advanceTimersByTime(400)
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['E1', 'F1'])
    expect(selectionOf('entrada')).toBe('e2')
    expect(selected()).toBe('f2')
  })

  it('Esperar de uma lista segue contando com outra aba aberta e dispara a música da própria lista', () => {
    const wait = createCue({ id: 'w', name: 'Esperar', listId: 'festa', step: { kind: 'wait', seconds: 5, from: 'start' } })
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('f1', 'festa'), wait, music('f2', 'festa')])
    controller.setActiveList('festa')
    controller.go()
    expect(pending()).toMatchObject({ listId: 'festa', phase: 'count', targetId: 'f2' })
    controller.setActiveList('entrada')
    expect(pending()).not.toBeNull()
    vi.mocked(engine.armCue).mockClear()
    vi.advanceTimersByTime(5000)
    expect(played).toEqual(['F1', 'F2'])
    expect(selected()).toBe('e1')
    expect(selectionOf('festa')).toBeNull()
    expect(engine.armCue).not.toHaveBeenCalled()
  })

  it('TOCAR na outra aba não cancela a Esperar da lista que conta', () => {
    const wait = createCue({ id: 'w', name: 'Esperar', listId: 'festa', step: { kind: 'wait', seconds: 5, from: 'start' } })
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa'), wait, music('f2', 'festa')])
    controller.setActiveList('festa')
    controller.go()
    controller.setActiveList('entrada')
    vi.advanceTimersByTime(1000)
    expect(controller.go()).toBe(true)
    expect(pending()).toMatchObject({ listId: 'festa', targetId: 'f2' })
    vi.advanceTimersByTime(4000)
    expect(played).toEqual(['F1', 'E1', 'F2'])
  })
})

describe('cada lista com a sua trava automática e a sua espera', () => {
  const waitIn = (id: string, listId: string, seconds: number) =>
    createCue({ id, name: 'Esperar', listId, step: { kind: 'wait', seconds, from: 'start' } })

  it('TOCAR na Entrada não segura a emenda da Festa logo depois', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa', { autoFollow: true }), music('f2', 'festa')])
    controller.selectCue('f2', 'festa')
    expect(controller.go()).toBe(true)
    vi.advanceTimersByTime(100)
    expect(controller.followNext('f1', 'ch-f1', plain)).toBe(true)
    expect(played).toEqual(['E1', 'F2'])
    expect(selectionOf('festa')).toBeNull()
  })

  it('a emenda da Festa não segura o TOCAR da Entrada logo depois; o toque duplo segue barrado', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa', { autoFollow: true }), music('f2', 'festa')])
    controller.selectCue('f2', 'festa')
    expect(controller.followNext('f1', 'ch-f1', plain)).toBe(true)
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(true)
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['F2', 'E1'])
  })

  it('a emenda da mesma lista ainda segura o TOCAR dela (não pula duas faixas)', () => {
    load([list('entrada'), list('festa')], [music('f1', 'festa', { autoFollow: true }), music('f2', 'festa'), music('f3', 'festa'), music('e1', 'entrada')])
    controller.setActiveList('festa')
    controller.selectCue('f2')
    expect(controller.followNext('f1', 'ch-f1', plain)).toBe(true)
    vi.advanceTimersByTime(100)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['F2'])
  })

  it('a Esperar da Festa dispara mesmo com um TOCAR na Entrada no mesmo instante', () => {
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('f1', 'festa'), waitIn('w', 'festa', 5), music('f2', 'festa')])
    controller.setActiveList('festa')
    controller.go()
    controller.setActiveList('entrada')
    vi.advanceTimersByTime(4900)
    expect(controller.go()).toBe(true)
    vi.advanceTimersByTime(100)
    expect(played).toEqual(['F1', 'E1', 'F2'])
    expect(engine.notice).not.toHaveBeenCalledWith('info', 'cue', 'A espera foi cancelada: outro disparo no mesmo instante')
  })

  it('duas listas com Esperar contando ao mesmo tempo: cada uma dispara a sua', () => {
    load(
      [list('entrada'), list('festa')],
      [music('e1', 'entrada'), waitIn('we', 'entrada', 3), music('e2', 'entrada'), music('f1', 'festa'), waitIn('wf', 'festa', 5), music('f2', 'festa')],
    )
    controller.setActiveList('festa')
    controller.go()
    controller.setActiveList('entrada')
    vi.advanceTimersByTime(500)
    controller.go()
    expect(pending('festa')).toMatchObject({ targetId: 'f2', phase: 'count' })
    expect(pending('entrada')).toMatchObject({ targetId: 'e2', phase: 'count' })
    vi.advanceTimersByTime(3000)
    expect(played).toEqual(['F1', 'E1', 'E2'])
    expect(pending('festa')).not.toBeNull()
    vi.advanceTimersByTime(1500)
    expect(played).toEqual(['F1', 'E1', 'E2', 'F2'])
    expect(pending('festa')).toBeNull()
    expect(pending('entrada')).toBeNull()
  })

  it('o Cancelar da linha cancela só a espera da lista dela', () => {
    load(
      [list('entrada'), list('festa')],
      [music('e1', 'entrada'), waitIn('we', 'entrada', 3), music('e2', 'entrada'), music('f1', 'festa'), waitIn('wf', 'festa', 5), music('f2', 'festa')],
    )
    controller.setActiveList('festa')
    controller.go()
    controller.setActiveList('entrada')
    vi.advanceTimersByTime(500)
    controller.go()
    controller.cancelWait('entrada')
    expect(pending('entrada')).toBeNull()
    vi.advanceTimersByTime(5000)
    expect(played).toEqual(['F1', 'E1', 'F2'])
  })
})
