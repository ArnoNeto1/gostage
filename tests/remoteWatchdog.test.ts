import { describe, expect, it } from 'vitest'
import { STALE_MS, isStale } from '../src/remote/watchdog'

describe('isStale', () => {
  it('limite padrão é 3 s', () => {
    expect(STALE_MS).toBe(3000)
  })

  it('ouviu há pouco: não está morta', () => {
    expect(isStale(10_000, 10_000)).toBe(false)
    expect(isStale(10_000, 12_999)).toBe(false)
  })

  it('3 s de silêncio: morta', () => {
    expect(isStale(10_000, 13_000)).toBe(true)
    expect(isStale(10_000, 60_000)).toBe(true)
  })

  it('aceita outro limite', () => {
    expect(isStale(0, 500, 400)).toBe(true)
  })
})
