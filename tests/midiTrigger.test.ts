import { describe, expect, it, vi } from 'vitest'
import type { KeyAction } from '../src/app/hotkeys'
import { createMidiTrigger } from '../src/app/midiTrigger'
import type { DuckMode } from '../src/domain/types'

function setup(mode: DuckMode = 'toggle') {
  vi.useFakeTimers()
  const dispatched: KeyAction[] = []
  let duckMode: DuckMode = mode
  const trigger = createMidiTrigger({
    dispatch: (a) => dispatched.push(a),
    duckMode: () => duckMode,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  })
  return { trigger, dispatched, setMode: (m: DuckMode) => (duckMode = m) }
}

const down = { pressed: true }
const up = { pressed: false }

describe('midiTrigger', () => {
  it('note-on, note-on duplicado e note-off em Tocar dão um dispatch', () => {
    const { trigger, dispatched } = setup()
    trigger.onEvent('go', down)
    trigger.onEvent('go', down)
    trigger.onEvent('go', up)
    expect(dispatched).toEqual(['go'])
    vi.useRealTimers()
  })

  it('apertar de novo depois de soltar dispara de novo', () => {
    const { trigger, dispatched } = setup()
    trigger.onEvent('go', down)
    trigger.onEvent('go', up)
    trigger.onEvent('go', down)
    expect(dispatched).toEqual(['go', 'go'])
    vi.useRealTimers()
  })

  it('CC 0, 127, 100, 20, 127 dá dois dispatches', () => {
    const { trigger, dispatched } = setup()
    for (const value of [0, 127, 100, 20, 127]) trigger.onEvent('lowerRaiseAll', { pressed: value >= 64 })
    expect(dispatched).toEqual(['lowerRaiseAll', 'lowerRaiseAll'])
    vi.useRealTimers()
  })

  it('efeitos e outras ações mandam a ação do teclado', () => {
    const { trigger, dispatched } = setup()
    trigger.onEvent('pad:3', down)
    trigger.onEvent('selectNext', down)
    expect(dispatched).toEqual(['pad:3', 'selectNext'])
    vi.useRealTimers()
  })

  describe('Parar tudo', () => {
    it('soltar em 999 ms não dispara nada', () => {
      const { trigger, dispatched } = setup()
      trigger.onEvent('panic', down)
      vi.advanceTimersByTime(999)
      trigger.onEvent('panic', up)
      vi.advanceTimersByTime(5000)
      expect(dispatched).toEqual([])
      vi.useRealTimers()
    })

    it('segurar 1000 ms dispara uma vez (e soltar depois não dispara outra)', () => {
      const { trigger, dispatched } = setup()
      trigger.onEvent('panic', down)
      vi.advanceTimersByTime(1000)
      expect(dispatched).toEqual(['panic'])
      trigger.onEvent('panic', up)
      vi.advanceTimersByTime(5000)
      expect(dispatched).toEqual(['panic'])
      vi.useRealTimers()
    })

    it('note-on duplicado não reinicia a contagem', () => {
      const { trigger, dispatched } = setup()
      trigger.onEvent('panic', down)
      vi.advanceTimersByTime(600)
      trigger.onEvent('panic', down)
      vi.advanceTimersByTime(400)
      expect(dispatched).toEqual(['panic'])
      vi.useRealTimers()
    })
  })

  describe('Microfone', () => {
    it('em segurar: apertar abaixa e soltar sobe', () => {
      const { trigger, dispatched } = setup('push')
      trigger.onEvent('duck', down)
      trigger.onEvent('duck', up)
      expect(dispatched).toEqual(['duckPress', 'duckRelease'])
      vi.useRealTimers()
    })

    it('em alternar: cada aperto alterna e soltar não faz nada', () => {
      const { trigger, dispatched } = setup('toggle')
      trigger.onEvent('duck', down)
      trigger.onEvent('duck', up)
      trigger.onEvent('duck', down)
      expect(dispatched).toEqual(['duckToggle', 'duckToggle'])
      vi.useRealTimers()
    })

    it('releaseAll com o microfone apertado (segurar) manda duckRelease', () => {
      const { trigger, dispatched } = setup('push')
      trigger.onEvent('duck', down)
      trigger.releaseAll()
      expect(dispatched).toEqual(['duckPress', 'duckRelease'])
      trigger.releaseAll()
      expect(dispatched).toEqual(['duckPress', 'duckRelease'])
      vi.useRealTimers()
    })

    it('se o modo muda com ele apertado, soltar sobe do mesmo jeito', () => {
      const { trigger, dispatched, setMode } = setup('push')
      trigger.onEvent('duck', down)
      setMode('toggle')
      trigger.onEvent('duck', up)
      expect(dispatched).toEqual(['duckPress', 'duckRelease'])
      vi.useRealTimers()
    })
  })

  it('releaseAll cancela o Parar tudo que estava sendo segurado', () => {
    const { trigger, dispatched } = setup()
    trigger.onEvent('panic', down)
    trigger.releaseAll()
    vi.advanceTimersByTime(5000)
    expect(dispatched).toEqual([])
    vi.useRealTimers()
  })

  it('releaseAll em modo alternar não dispara nada e deixa apertar de novo', () => {
    const { trigger, dispatched } = setup()
    trigger.onEvent('go', down)
    trigger.releaseAll()
    trigger.onEvent('go', down)
    expect(dispatched).toEqual(['go', 'go'])
    vi.useRealTimers()
  })
})
