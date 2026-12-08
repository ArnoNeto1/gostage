import { describe, expect, it } from 'vitest'
import { createClock } from '../src/remote/clock'

describe('createClock', () => {
  it('sem amostra, ajuste zero', () => {
    expect(createClock().offset()).toBe(0)
  })

  it('offset = hostTime + rtt/2 - receivedAt', () => {
    const c = createClock()
    c.sample(1000, 5000, 1040)
    expect(c.offset()).toBe(5000 + 20 - 1040)
  })

  it('usa a amostra de menor ida e volta', () => {
    const c = createClock()
    c.sample(0, 10_000, 200) // ida e volta 200 ms
    c.sample(1000, 11_000, 1040) // ida e volta 40 ms
    expect(c.offset()).toBe(11_000 + 20 - 1040)
  })

  it('só guarda as últimas 10 amostras', () => {
    const c = createClock()
    c.sample(0, 0, 10) // ida e volta 10 ms, a melhor, mas será esquecida
    for (let i = 1; i <= 10; i++) c.sample(i * 1000, i * 1000, i * 1000 + 100)
    expect(c.offset()).toBe(1000 + 50 - 1100)
  })

  it('ignora amostra com ida e volta negativa', () => {
    const c = createClock()
    c.sample(100, 5000, 50)
    expect(c.offset()).toBe(0)
  })
})
