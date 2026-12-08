import { describe, expect, it } from 'vitest'
import { createHold } from '../src/remote/hold'

/** Relógio de mentira: setTimeout/clearTimeout controlados à mão. */
function fakeTimers() {
  let now = 0
  let next = 1
  const pending = new Map<number, { at: number; fn: () => void }>()
  return {
    timers: {
      set: (fn: () => void, ms: number) => {
        const id = next++
        pending.set(id, { at: now + ms, fn })
        return id
      },
      clear: (id: unknown) => void pending.delete(id as number),
      now: () => now,
    },
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        pending.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = end
    },
  }
}

describe('createHold', () => {
  it('soltar antes do tempo não dispara', () => {
    const t = fakeTimers()
    let fired = 0
    const hold = createHold(1000, () => fired++, t.timers)
    hold.down()
    t.advance(999)
    hold.up()
    t.advance(5000)
    expect(fired).toBe(0)
  })

  it('segurar o tempo todo dispara uma vez', () => {
    const t = fakeTimers()
    let fired = 0
    const hold = createHold(1000, () => fired++, t.timers)
    hold.down()
    t.advance(1000)
    t.advance(5000)
    expect(fired).toBe(1)
    hold.up()
    expect(fired).toBe(1)
  })

  it('progresso na metade é 0,5; parado é 0', () => {
    const t = fakeTimers()
    const hold = createHold(1000, () => {}, t.timers)
    expect(hold.progress(t.timers.now())).toBe(0)
    hold.down()
    t.advance(500)
    expect(hold.progress(t.timers.now())).toBe(0.5)
    hold.up()
    expect(hold.progress(t.timers.now())).toBe(0)
  })

  it('down repetido não reinicia a contagem nem dispara duas vezes', () => {
    const t = fakeTimers()
    let fired = 0
    const hold = createHold(1000, () => fired++, t.timers)
    hold.down()
    t.advance(600)
    hold.down()
    t.advance(400)
    expect(fired).toBe(1)
  })

  it('pode segurar de novo depois de soltar', () => {
    const t = fakeTimers()
    let fired = 0
    const hold = createHold(1000, () => fired++, t.timers)
    hold.down()
    t.advance(1000)
    hold.up()
    hold.down()
    t.advance(1000)
    expect(fired).toBe(2)
  })
})
