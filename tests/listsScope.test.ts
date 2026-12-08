import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowDue } from '../src/audio/followPlan'
import type { ChannelInfo, EngineSnapshot } from '../src/audio/types'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue, CueList } from '../src/domain/types'
import { useProjectStore } from '../src/store/projectStore'
import { selectedIn, useUiStore } from '../src/store/uiStore'

// O que um gesto numa aba pode atingir no motor: a troca alinhada pendente de outra lista segue (o alcance que o
// controlador passa ao `armCue`/`playCue`), o TOCAR só sai do Repetir trecho da própria aba e, no recomeçar, a
// próxima depois da última volta à primeira música.

const engine = AudioEngine.get()
const selectionOf = (listId: string): string | null => selectedIn(useUiStore.getState(), listId)
const plain: FollowDue = { crossfade: 4, plan: null }
type Scope = (cueId: string) => boolean

const music = (id: string, listId: string, extra: Partial<Cue> = {}): Cue =>
  createCue({ id, name: id.toUpperCase(), assetId: 'x', listId, ...extra })
const list = (id: string, extra: Partial<CueList> = {}): CueList => ({
  id, name: id, sequenceFollow: false, sequenceFollowSeconds: 6, sequenceSmartFollow: false, loop: false, ...extra,
})
const channel = (id: string, cueId: string, extra: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id, cueId, name: cueId, status: 'playing', loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null, ...extra,
})

function load(lists: CueList[], cues: Cue[]): void {
  useProjectStore.setState({ project: { ...createProject('Teste'), lists, cues }, revision: 0 })
}

/** O alcance (3º argumento do `playCue`, 2º do `armCue`) da última chamada. */
const lastPlayScope = (): Scope => vi.mocked(engine.playCue).mock.calls.at(-1)?.[2] as Scope
const lastArmScope = (): Scope => vi.mocked(engine.armCue).mock.calls.at(-1)?.[1] as Scope

let played: string[] = []
let snapshot: ChannelInfo[] = []
let stops: Array<() => void> = []

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
})

afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.advanceTimersByTime(10_000)
  played = []
  snapshot = []
  vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
    played.push(cue.name)
    return `ch-${cue.id}-${played.length}`
  })
  vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
  vi.spyOn(engine, 'exitVamp').mockImplementation(() => undefined)
  vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
  vi.spyOn(engine, 'liveChannels').mockImplementation(() => [])
  vi.spyOn(engine, 'getSnapshot').mockImplementation(() => ({ channels: snapshot }) as unknown as EngineSnapshot)
  vi.spyOn(engine, 'setChannelEndHandler').mockImplementation(() => undefined)
  useUiStore.setState({ activeListId: 'entrada', listSelection: {}, selectedCueId: null, markedCueIds: [] })
  stops = [controller.startSelectionSync(), controller.startSteps()]
})

afterEach(() => {
  controller.cancelWait()
  for (const stop of stops) stop()
  vi.restoreAllMocks()
})

describe('troca alinhada pendente da Festa: gestos na Entrada não a desfazem', () => {
  const twoLists = (): void =>
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), music('e2', 'entrada'), music('f1', 'festa'), music('f2', 'festa')])

  it('trocar de aba: o armCue da aba nova só alcança a lista dela', () => {
    twoLists()
    controller.setActiveList('festa')
    expect(lastArmScope()('f2')).toBe(true)
    controller.setActiveList('entrada')
    const scope = lastArmScope()
    expect([scope('e1'), scope('f2')]).toEqual([true, false])
  })

  it('TOCAR na Entrada, ▶ da linha e Tocar juntas: o disparo só alcança as pendentes da Entrada', () => {
    twoLists()
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['E1'])
    expect([lastPlayScope()('e2'), lastPlayScope()('f2')]).toEqual([true, false])
    controller.playNow(music('e2', 'entrada'))
    expect(lastPlayScope()('f2')).toBe(false)
    vi.advanceTimersByTime(1000)
    useUiStore.getState().toggleMarked('e1')
    useUiStore.getState().toggleMarked('e2')
    expect(controller.playMarked()).toBe(true)
    expect(lastPlayScope()('f2')).toBe(false)
  })

  it('a Esperar da Entrada dispara com a Festa pendente: o disparo só alcança a Entrada', () => {
    const wait = createCue({ id: 'w', name: 'Esperar', listId: 'entrada', step: { kind: 'wait', seconds: 5, from: 'start' } })
    load([list('entrada'), list('festa')], [music('e1', 'entrada'), wait, music('e2', 'entrada'), music('f1', 'festa')])
    controller.go()
    vi.advanceTimersByTime(5000)
    expect(played).toEqual(['E1', 'E2'])
    const scope = lastPlayScope()
    expect([scope('e2'), scope('f1')]).toEqual([true, false])
  })

  it('a próxima da troca pendente foi apagada do evento: o re-arme a alcança (desfaz, como antes)', () => {
    load([list('festa')], [music('f1', 'festa'), music('f2', 'festa'), music('f3', 'festa')])
    controller.setActiveList('festa')
    controller.selectCue('f2', 'festa')
    useProjectStore.getState().removeCue('f2')
    // O listSelection re-armou a aba com a linha que ocupou o lugar; o alcance pega a faixa que saiu do evento.
    expect(vi.mocked(engine.armCue).mock.calls.at(-1)?.[0]).toMatchObject({ id: 'f3' })
    const scope = lastArmScope()
    expect([scope('f2'), scope('f3')]).toEqual([true, true])
    controller.go()
    expect(lastPlayScope()('f2')).toBe(true)
  })

  it('na mesma lista, como antes: o TOCAR da Festa alcança as pendentes da Festa', () => {
    twoLists()
    controller.setActiveList('festa')
    controller.go()
    expect(lastPlayScope()('f2')).toBe(true)
  })
})

describe('Repetir trecho: o TOCAR só sai da repetição de uma faixa da aba aberta', () => {
  it('a Pausa repete com a Entrada aberta: o TOCAR toca a próxima da Entrada', () => {
    load([list('entrada'), list('pausa')], [music('e1', 'entrada'), music('p1', 'pausa')])
    snapshot = [channel('ch-p1', 'p1', { vamp: 'repeating' })]
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['E1'])
    expect(engine.exitVamp).not.toHaveBeenCalled()
  })

  it('com a aba da Pausa aberta, o TOCAR sai da repetição dela', () => {
    load([list('entrada'), list('pausa')], [music('e1', 'entrada'), music('p1', 'pausa'), music('p2', 'pausa')])
    controller.setActiveList('pausa')
    snapshot = [channel('ch-p1', 'p1', { vamp: 'repeating' })]
    expect(controller.go()).toBe(true)
    expect(played).toEqual([])
    expect(engine.exitVamp).toHaveBeenCalledWith('ch-p1')
  })
})

describe('Recomeçar do início: depois da última, a próxima é a primeira música', () => {
  const loopOn = { sequenceFollow: true, loop: true }

  it('TOCAR na última: a próxima mostrada é a primeira música com áudio (não o fim), e a emenda ainda entra nela', () => {
    const volume = createCue({ id: 'v', name: 'Volume', listId: 'festa', step: { kind: 'volume', target: null, level: 0.5, seconds: 1, stopAtZero: false } })
    load([list('festa', loopOn)], [volume, music('f1', 'festa'), music('f2', 'festa', { autoFollow: true })])
    controller.selectCue('f2', 'festa')
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['F2'])
    expect(selectionOf('festa')).toBe('f1')
    vi.advanceTimersByTime(1000)
    expect(controller.followNext('f2', 'ch-f2-1', plain)).toBe(true)
    expect(played).toEqual(['F2', 'F1'])
    expect(selectionOf('festa')).toBe('f2')
  })

  it('a emenda da última volta ao começo: a próxima mostrada já é a primeira; sem recomeçar, o fim', () => {
    load([list('festa', loopOn), list('outra')], [music('f1', 'festa'), music('f2', 'festa', { autoFollow: true }), music('o1', 'outra')])
    controller.setActiveList('festa')
    controller.selectCue('f2', 'festa')
    controller.go()
    expect(selectionOf('festa')).toBe('f1')
    useProjectStore.getState().updateList('festa', { loop: false })
    controller.selectCue('f2', 'festa')
    vi.advanceTimersByTime(1000)
    controller.go()
    expect(selectionOf('festa')).toBeNull()
  })
})
