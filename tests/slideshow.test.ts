import { describe, expect, it } from 'vitest'
import { SLIDE_SECONDS } from '../src/domain/screen'
import { msToNextSlide, slideIndex } from '../src/projector/slideshow'

// A Sequência de fotos pelo relógio: qual foto está à mostra e quanto falta para a próxima.

describe('Sequência de fotos', () => {
  it('index loops after last', () => {
    expect(slideIndex(0, 0, 3, 5)).toBe(0)
    expect(slideIndex(0, 10_000, 3, 5)).toBe(2)
    expect(slideIndex(0, 15_000, 3, 5)).toBe(0)
    expect(slideIndex(0, 21_000, 3, 5)).toBe(1)
    expect(slideIndex(0, 1000, 0, 5)).toBe(-1)
  })

  it('5 s default spacing', () => {
    expect(SLIDE_SECONDS.default).toBe(5)
    expect(slideIndex(1000, 5999, 4, SLIDE_SECONDS.default)).toBe(0)
    expect(slideIndex(1000, 6000, 4, SLIDE_SECONDS.default)).toBe(1)
    // Relógio antes do começo: a primeira.
    expect(slideIndex(1000, 500, 4, SLIDE_SECONDS.default)).toBe(0)
  })

  it('next slide time', () => {
    expect(msToNextSlide(0, 0, 5)).toBe(5000)
    expect(msToNextSlide(0, 3000, 5)).toBe(2000)
    expect(msToNextSlide(0, 5000, 5)).toBe(5000)
    expect(msToNextSlide(1000, 13_500, 2)).toBe(1500)
  })
})
