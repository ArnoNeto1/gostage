import { describe, expect, it } from 'vitest'
import { fadeStyle, nextLayers } from '../src/projector/view'

describe('telão: camadas', () => {
  it('alterna entre as duas camadas', () => {
    expect(nextLayers(0)).toEqual({ show: 1, hide: 0 })
    expect(nextLayers(1)).toEqual({ show: 0, hide: 1 })
  })

  it('fusão pela opacidade, no tempo pedido', () => {
    expect(fadeStyle(500)).toBe('opacity 500ms linear')
    expect(fadeStyle(0)).toBe('none')
    expect(fadeStyle(-10)).toBe('none')
  })
})
