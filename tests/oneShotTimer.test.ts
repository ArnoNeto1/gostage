import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OneShotTimer } from '../src/audio/oneShotTimer'

describe('OneShotTimer (prazos de um disparo do roteiro)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('roda a ação uma vez, no prazo', () => {
    const timer = new OneShotTimer()
    const action = vi.fn()
    timer.set(50, action)
    vi.advanceTimersByTime(49)
    expect(action).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(action).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(action).toHaveBeenCalledTimes(1)
  })

  it('marcar de novo substitui o que estava marcado', () => {
    const timer = new OneShotTimer()
    const first = vi.fn()
    const second = vi.fn()
    timer.set(50, first)
    timer.set(80, second)
    vi.advanceTimersByTime(1000)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('clear cancela; sem nada marcado, não faz nada; depois de rodar, dá para marcar de novo', () => {
    const timer = new OneShotTimer()
    const action = vi.fn()
    timer.clear()
    timer.set(50, action)
    timer.clear()
    timer.clear()
    vi.advanceTimersByTime(1000)
    expect(action).not.toHaveBeenCalled()
    timer.set(10, action)
    vi.advanceTimersByTime(10)
    timer.set(10, action)
    vi.advanceTimersByTime(10)
    expect(action).toHaveBeenCalledTimes(2)
  })
})
