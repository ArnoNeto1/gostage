import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KeyAction } from '../src/app/hotkeys'
import { installMidiBridge, type MidiBridgeDeps } from '../src/app/midiBridge'
import { EMPTY_MIDI_MAP } from '../src/app/midiMap'
import type { DuckMode } from '../src/domain/types'
import { onMidiMapChange, useMidiStore } from '../src/store/midiStore'

const NOTE_ON_10 = 0x99 // canal 10
const NOTE_OFF_10 = 0x89

interface Harness {
  posts: unknown[]
  dispatched: KeyAction[]
  toasts: Array<[string, string]>
  saved: unknown[]
  send(data: unknown): void
  message(status: number, data1: number, data2: number): void
  setMode(m: DuckMode): void
  dispose(): void
}

function setup(): Harness {
  vi.useFakeTimers()
  const posts: unknown[] = []
  const dispatched: KeyAction[] = []
  const toasts: Array<[string, string]> = []
  const saved: unknown[] = []
  onMidiMapChange((m) => saved.push(m))
  let handler: (d: unknown) => void = () => undefined
  let mode: DuckMode = 'toggle'
  const deps: MidiBridgeDeps = {
    post: (m) => posts.push(m),
    listen: (h) => {
      handler = h
    },
    dispatch: (a) => dispatched.push(a),
    duckMode: () => mode,
    toast: (level, message) => toasts.push([level, message]),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  }
  const dispose = installMidiBridge(deps)
  const send = (data: unknown): void => handler(data)
  return {
    posts,
    dispatched,
    toasts,
    saved,
    send,
    message: (status, data1, data2) => send({ type: 'stagecue:midi:message', status, data1, data2 }),
    setMode: (m) => (mode = m),
    dispose,
  }
}

beforeEach(() => {
  useMidiStore.setState({ map: EMPTY_MIDI_MAP, devices: [], learning: null })
})

afterEach(() => {
  onMidiMapChange(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('midiBridge', () => {
  it('manda o hello ao instalar', () => {
    const h = setup()
    expect(h.posts).toEqual([{ type: 'stagecue:midi:hello' }])
  })

  it('com Aprender aberto, o primeiro aperto grava a ligação e não dispara', () => {
    const h = setup()
    useMidiStore.getState().startLearning('go')
    h.message(NOTE_ON_10, 36, 100)
    expect(useMidiStore.getState().map.go).toEqual({ kind: 'note', number: 36, channel: 10 })
    expect(useMidiStore.getState().learning).toBeNull()
    expect(h.dispatched).toEqual([])
    expect(h.saved).toHaveLength(1)
    // soltar o botão que ensinou não dispara nem ensina
    h.message(NOTE_OFF_10, 36, 0)
    expect(h.dispatched).toEqual([])
  })

  it('soltar ou CC abaixo da metade não ensina', () => {
    const h = setup()
    useMidiStore.getState().startLearning('go')
    h.message(NOTE_OFF_10, 36, 0)
    h.message(0x99, 36, 0)
    h.message(0xb0, 64, 10)
    h.message(0xe0, 0, 64) // pitch bend: ignorado
    expect(useMidiStore.getState().learning).toBe('go')
    expect(useMidiStore.getState().map).toEqual({})
  })

  it('um CC apertado ensina, e a repetição do mesmo aperto não dispara', () => {
    const h = setup()
    useMidiStore.getState().startLearning('panic')
    h.message(0xb0, 64, 127)
    expect(useMidiStore.getState().map.panic).toEqual({ kind: 'cc', number: 64, channel: 1 })
    h.message(0xb0, 64, 127)
    h.message(0xb0, 64, 100)
    vi.advanceTimersByTime(2000)
    expect(h.dispatched).toEqual([])
    h.message(0xb0, 64, 0)
    h.message(0xb0, 64, 127)
    vi.advanceTimersByTime(1000)
    expect(h.dispatched).toEqual(['panic'])
  })

  it('o conflito tira a ligação da ação antiga e avisa', () => {
    const h = setup()
    useMidiStore.getState().startLearning('go')
    h.message(NOTE_ON_10, 36, 100)
    h.message(NOTE_OFF_10, 36, 0)
    useMidiStore.getState().startLearning('selectNext')
    h.message(NOTE_ON_10, 36, 100)
    expect(useMidiStore.getState().map.go).toBeUndefined()
    expect(useMidiStore.getState().map.selectNext).toBeDefined()
    expect(h.toasts).toEqual([['info', 'Nota 36 · canal 10 saiu de Tocar']])
  })

  it('sem Aprender, a nota ligada a Tocar chama go', () => {
    const h = setup()
    useMidiStore.getState().load({ go: { kind: 'note', number: 36, channel: 10 } })
    h.message(NOTE_ON_10, 36, 100)
    h.message(NOTE_ON_10, 36, 100)
    h.message(NOTE_OFF_10, 36, 0)
    expect(h.dispatched).toEqual(['go'])
  })

  it('nota sem ligação, outro canal e mensagem de sistema não fazem nada', () => {
    const h = setup()
    useMidiStore.getState().load({ go: { kind: 'note', number: 36, channel: 10 } })
    h.message(NOTE_ON_10, 37, 100)
    h.message(0x90, 36, 100)
    h.message(0xf8, 0, 0)
    h.message(0x99, 300, 1)
    h.send({ type: 'stagecue:midi:message', status: 'x' })
    expect(h.dispatched).toEqual([])
  })

  it('Microfone em segurar: apertar e soltar', () => {
    const h = setup()
    h.setMode('push')
    useMidiStore.getState().load({ duck: { kind: 'note', number: 40, channel: 1 } })
    h.message(0x90, 40, 90)
    h.message(0x80, 40, 0)
    expect(h.dispatched).toEqual(['duckPress', 'duckRelease'])
  })

  it('aviso de desconexão solta tudo e mostra o toast', () => {
    const h = setup()
    h.setMode('push')
    useMidiStore.getState().load({ duck: { kind: 'note', number: 40, channel: 1 } })
    h.message(0x90, 40, 90)
    h.send({ type: 'stagecue:midi:notice', kind: 'disconnected', name: 'Launchpad' })
    expect(h.dispatched).toEqual(['duckPress', 'duckRelease'])
    expect(h.toasts).toEqual([['warning', 'A controladora Launchpad desconectou.']])
  })

  it('cada nova lista de aparelhos também solta tudo (o host pode reabrir em silêncio)', () => {
    const h = setup()
    h.setMode('push')
    useMidiStore.getState().load({ duck: { kind: 'note', number: 40, channel: 1 } })
    h.message(0x90, 40, 90)
    h.send({ type: 'stagecue:midi:devices', names: ['Launchpad'] })
    expect(h.dispatched).toEqual(['duckPress', 'duckRelease'])
    expect(useMidiStore.getState().devices).toEqual(['Launchpad'])
  })

  it('lista de aparelhos também cancela o Parar tudo que estava sendo segurado', () => {
    const h = setup()
    useMidiStore.getState().load({ panic: { kind: 'note', number: 41, channel: 1 } })
    h.message(0x90, 41, 90)
    vi.advanceTimersByTime(500)
    h.send({ type: 'stagecue:midi:devices', names: [] })
    vi.advanceTimersByTime(2000)
    expect(h.dispatched).toEqual([])
  })

  it('começar a Aprender com o Microfone (segurar) apertado solta o Microfone', () => {
    const h = setup()
    h.setMode('push')
    useMidiStore.getState().load({ duck: { kind: 'note', number: 40, channel: 1 } })
    h.message(0x90, 40, 90)
    useMidiStore.getState().startLearning('go')
    expect(h.dispatched).toEqual(['duckPress', 'duckRelease'])
  })

  it('começar a Aprender com o Parar tudo apertado cancela o segurar', () => {
    const h = setup()
    useMidiStore.getState().load({ panic: { kind: 'note', number: 41, channel: 1 } })
    h.message(0x90, 41, 90)
    vi.advanceTimersByTime(500)
    useMidiStore.getState().startLearning('go')
    vi.advanceTimersByTime(2000)
    expect(h.dispatched).toEqual([])
  })

  it('tirar a ligação do Parar tudo apertado cancela o segurar', () => {
    const h = setup()
    useMidiStore.getState().load({ panic: { kind: 'note', number: 41, channel: 1 } })
    h.message(0x90, 41, 90)
    vi.advanceTimersByTime(500)
    useMidiStore.getState().remove('panic')
    vi.advanceTimersByTime(2000)
    expect(h.dispatched).toEqual([])
  })

  it('aparelho que some limpa o botão recém-ensinado (o próximo aperto dispara)', () => {
    const h = setup()
    useMidiStore.getState().startLearning('go')
    h.message(NOTE_ON_10, 36, 100)
    h.send({ type: 'stagecue:midi:notice', kind: 'disconnected', name: 'Pad' })
    h.message(NOTE_ON_10, 36, 100)
    expect(h.dispatched).toEqual(['go'])
  })

  it('lista de aparelhos inválida é ignorada', () => {
    const h = setup()
    h.send({ type: 'stagecue:midi:devices', names: ['A', 3] })
    h.send({ type: 'stagecue:midi:devices' })
    expect(useMidiStore.getState().devices).toEqual([])
  })

  it('avisos de conectada e em uso mostram o toast certo', () => {
    const h = setup()
    h.send({ type: 'stagecue:midi:notice', kind: 'connected', name: 'Pad X' })
    h.send({ type: 'stagecue:midi:notice', kind: 'busy', name: 'Pad X' })
    h.send({ type: 'stagecue:midi:notice', kind: 'outro', name: 'Pad X' })
    expect(h.toasts).toEqual([
      ['info', 'Pad X conectada.'],
      ['warning', 'Pad X está em uso por outro programa.'],
    ])
  })

  it('mensagens estranhas não quebram', () => {
    const h = setup()
    for (const data of [null, undefined, 'x', 5, [], { type: 'outra' }]) expect(() => h.send(data)).not.toThrow()
  })

  it('desfazer a ponte para de ouvir e solta tudo', () => {
    const h = setup()
    h.setMode('push')
    useMidiStore.getState().load({ duck: { kind: 'note', number: 40, channel: 1 } })
    h.message(0x90, 40, 90)
    h.dispose()
    expect(h.dispatched).toEqual(['duckPress', 'duckRelease'])
    h.message(0x90, 40, 90)
    expect(h.dispatched).toHaveLength(2)
  })

  it('fora do app de Windows não faz nada', () => {
    vi.stubGlobal('chrome', undefined)
    const off = installMidiBridge()
    expect(typeof off).toBe('function')
    expect(() => off()).not.toThrow()
  })

  it('no app de Windows usa o canal do WebView2', () => {
    const posted: unknown[] = []
    const listeners: Array<(e: { data: unknown }) => void> = []
    vi.stubGlobal('chrome', {
      webview: {
        postMessage: (m: unknown) => posted.push(m),
        addEventListener: (_t: string, l: (e: { data: unknown }) => void) => listeners.push(l),
      },
    })
    installMidiBridge()
    expect(posted).toEqual([{ type: 'stagecue:midi:hello' }])
    expect(listeners).toHaveLength(1)
    listeners[0]({ data: { type: 'stagecue:midi:devices', names: ['A'] } })
    expect(useMidiStore.getState().devices).toEqual(['A'])
  })
})
