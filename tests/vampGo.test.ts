import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { ChannelInfo } from '../src/audio/types'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

// Repetir trecho no TOCAR: com uma faixa repetindo o trecho, o primeiro TOCAR sai da repetição (da mais
// recente que se ouve) e não toca nada; o seguinte toca a próxima. Pausada ou muda pelo Abaixar, ela não se
// ouve e não segura o TOCAR. O motor está de mentira aqui (o que ele mostra tocando e o exitVamp); o motor de
// verdade: tests/vampTurn.test.ts.

const engine = AudioEngine.get()
const selected = () => useUiStore.getState().selectedCueId

let played: string[] = []
let exited: string[] = []

const channel = (id: string, vamp: ChannelInfo['vamp'], startedAt: number, extra: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id,
  cueId: `cue-${id}`,
  name: id,
  status: 'playing',
  loop: false,
  volume: 1,
  startedAt,
  vamp,
  lowered: null,
  ...extra,
})

/** O que o motor mostra tocando agora. */
function showing(channels: ChannelInfo[]): void {
  const snapshot = engine.getSnapshot()
  vi.spyOn(engine, 'getSnapshot').mockReturnValue({ ...snapshot, channels })
}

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
  exited = []
  vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
    played.push(cue.name)
    return `ch-${cue.id}`
  })
  vi.spyOn(engine, 'exitVamp').mockImplementation((id: string) => {
    exited.push(id)
  })
  vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
  vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
  const cues = ['A', 'B', 'C'].map((name) => createCue({ id: name.toLowerCase(), name, assetId: 'x', autoFollow: true }))
  useProjectStore.setState({ project: { ...createProject('Teste'), cues }, revision: 0 })
  useUiStore.setState({ selectedCueId: 'a', mode: 'live' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TOCAR com faixa repetindo o trecho', () => {
  it('uma repetindo: o TOCAR só sai da repetição dela, sem tocar nem mudar a seleção', () => {
    showing([channel('ch1', 'repeating', 100)])
    expect(controller.go()).toBe(true)
    expect(exited).toEqual(['ch1'])
    expect(played).toEqual([])
    expect(selected()).toBe('a')
  })

  it('duas repetindo: sai só a mais recente; o TOCAR seguinte sai da outra, e o terceiro toca', () => {
    showing([channel('ch2', 'repeating', 200), channel('ch1', 'repeating', 100)])
    controller.go()
    expect(exited).toEqual(['ch2'])
    vi.advanceTimersByTime(500)
    showing([channel('ch2', 'exiting', 200), channel('ch1', 'repeating', 100)])
    controller.go()
    expect(exited).toEqual(['ch2', 'ch1'])
    expect(played).toEqual([])
    vi.advanceTimersByTime(500)
    showing([channel('ch2', 'exiting', 200), channel('ch1', 'exiting', 100)])
    controller.go()
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })

  it('nenhuma repetindo (saindo, desligada, parando ou a prévia do editor): o TOCAR de hoje', () => {
    showing([
      channel('ch1', 'exiting', 100),
      channel('ch2', 'off', 200),
      channel('ch3', 'repeating', 300, { status: 'stopping' }),
      channel('ch4', 'repeating', 400, { cueId: 'preview:a' }),
    ])
    expect(controller.go()).toBe(true)
    expect(exited).toEqual([])
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })

  it.each([
    ['muda pelo Abaixar', { lowered: 'mudo' }],
    ['descendo para a pausa do Abaixar', { lowered: 'pausa' }],
    ['pausada pelo Abaixar', { lowered: 'pausa', status: 'paused' }],
    ['pausada pelo operador', { status: 'paused' }],
  ] as const)('repetindo, mas %s (não se ouve): o TOCAR toca a próxima, e ela segue como está', (_name, extra) => {
    showing([channel('ch1', 'repeating', 100, extra)])
    expect(controller.go()).toBe(true)
    expect(exited).toEqual([])
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })

  it('repetindo no fundo (abaixada, mas se ouve): o TOCAR sai da repetição dela, como hoje', () => {
    showing([channel('ch1', 'repeating', 100, { lowered: 'fundo' })])
    expect(controller.go()).toBe(true)
    expect(exited).toEqual(['ch1'])
    expect(played).toEqual([])
    expect(selected()).toBe('a')
  })

  it('uma repetindo muda e outra no fundo: o TOCAR sai da que se ouve, mesmo sendo a mais antiga', () => {
    showing([channel('ch2', 'repeating', 200, { lowered: 'mudo' }), channel('ch1', 'repeating', 100, { lowered: 'fundo' })])
    controller.go()
    expect(exited).toEqual(['ch1'])
    expect(played).toEqual([])
  })

  it('o passador de slides segue a mesma regra: repetindo muda, ele toca a próxima', () => {
    showing([channel('ch1', 'repeating', 100, { lowered: 'mudo' })])
    controller.dispatchKeyAction('go')
    expect(exited).toEqual([])
    expect(played).toEqual(['A'])
  })

  it('a trava de 400 ms vem antes: um toque duplo sai da repetição uma vez e não toca a próxima', () => {
    showing([channel('ch1', 'repeating', 100)])
    controller.go()
    vi.advanceTimersByTime(120)
    expect(controller.go()).toBe(false)
    expect(exited).toEqual(['ch1'])
    expect(played).toEqual([])
  })

  it('o passador de slides (a ação do TOCAR no teclado) passa pelo mesmo caminho', () => {
    showing([channel('ch1', 'repeating', 100)])
    controller.dispatchKeyAction('go')
    expect(exited).toEqual(['ch1'])
    expect(played).toEqual([])
  })

  it('a emenda logo depois da saída passa (a trava foi gasta pela saída) e renova a trava: um TOCAR logo depois dela fica barrado', () => {
    useUiStore.setState({ selectedCueId: 'b' }) // A toca repetindo o trecho; a próxima é B
    showing([channel('ch1', 'repeating', 100, { cueId: 'a' })])
    expect(controller.go()).toBe(true)
    expect(exited).toEqual(['ch1'])
    vi.advanceTimersByTime(200)
    showing([channel('ch1', 'off', 100, { cueId: 'a' })])
    expect(controller.followNext('a', 'ch1', { crossfade: 2, plan: null })).toBe(true)
    expect(played).toEqual(['B'])
    expect(selected()).toBe('c')
    vi.advanceTimersByTime(300) // 500 ms depois da saída, 300 ms depois da emenda
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['B'])
  })

  it('um TOCAR que tocou (não saiu) continua barrando a emenda logo depois', () => {
    useUiStore.setState({ selectedCueId: 'b' })
    showing([])
    expect(controller.go()).toBe(true)
    vi.advanceTimersByTime(200)
    expect(controller.followNext('b', 'ch-b', { crossfade: 2, plan: null })).toBe(false)
    expect(played).toEqual(['B'])
  })

  it('a emenda e o Tocar juntas não saem da repetição', () => {
    showing([channel('ch1', 'repeating', 100)])
    useUiStore.setState({ selectedCueId: 'b' })
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan: null })).toBe(true)
    vi.advanceTimersByTime(500)
    useUiStore.setState({ markedCueIds: ['a', 'b'], selectedCueId: 'c' })
    expect(controller.playMarked()).toBe(true)
    expect(exited).toEqual([])
    expect(played).toEqual(['B', 'A', 'B'])
  })
})
