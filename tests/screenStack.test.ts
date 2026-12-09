import { describe, expect, it } from 'vitest'
import { clearStack, EMPTY_STACK, pushEntry, removeEntry, toggleBlank, visibleEntry, type ScreenEntry } from '../src/projector/screenStack'

// Quem ocupa o telão: o último disparo ativo; sem nada ativo (ou apagado), a tela fixa (`null`).

const photo = (id: string): ScreenEntry => ({ kind: 'photo', id, assetId: `foto-${id}` })
const video = (id: string): ScreenEntry => ({ kind: 'video', id, channelId: `ch-${id}` })
const slides = (id: string): ScreenEntry => ({ kind: 'slideshow', id, assetIds: ['a', 'b'], seconds: 5, startedAt: 0 })

describe('pilha do telão', () => {
  it('last pushed is visible', () => {
    const s = pushEntry(pushEntry(EMPTY_STACK, photo('f')), video('v'))
    expect(visibleEntry(s)?.id).toBe('v')
  })

  it('removing top shows previous still active', () => {
    const s = pushEntry(pushEntry(EMPTY_STACK, slides('s')), video('v'))
    expect(visibleEntry(removeEntry(s, 'v'))?.id).toBe('s')
    // Tirar uma coberta não muda o que está à mostra.
    expect(visibleEntry(removeEntry(s, 's'))?.id).toBe('v')
  })

  it('empty shows fixed screen', () => {
    expect(visibleEntry(EMPTY_STACK)).toBeNull()
    expect(visibleEntry(removeEntry(pushEntry(EMPTY_STACK, photo('f')), 'f'))).toBeNull()
  })

  it('panic clears stack', () => {
    const s = clearStack(pushEntry(pushEntry(EMPTY_STACK, photo('f')), video('v')))
    expect(s.entries).toEqual([])
    expect(visibleEntry(s)).toBeNull()
    // Limpar não mexe no Apagar telão.
    expect(clearStack(toggleBlank(EMPTY_STACK)).blank).toBe(true)
  })

  it('blank toggles over top', () => {
    const s = pushEntry(pushEntry(EMPTY_STACK, photo('f')), video('v'))
    const blank = toggleBlank(s)
    expect(blank.blank).toBe(true)
    expect(visibleEntry(blank)).toBeNull()
    expect(visibleEntry(toggleBlank(blank))?.id).toBe('v')
  })

  it('re-push moves to top', () => {
    const s = pushEntry(pushEntry(pushEntry(EMPTY_STACK, photo('f')), video('v')), photo('f'))
    expect(s.entries.map((e) => e.id)).toEqual(['v', 'f'])
    expect(visibleEntry(s)?.id).toBe('f')
  })

  it('funções puras: a pilha de antes não muda', () => {
    const s = pushEntry(EMPTY_STACK, photo('f'))
    pushEntry(s, video('v'))
    removeEntry(s, 'f')
    toggleBlank(s)
    expect(s.entries.map((e) => e.id)).toEqual(['f'])
    expect(s.blank).toBe(false)
  })
})
