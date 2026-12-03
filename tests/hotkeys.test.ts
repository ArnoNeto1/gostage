import { describe, expect, it } from 'vitest'
import { padSlotOf, resolveKeyAction, type HotkeyContext, type KeyEventLike } from '../src/app/hotkeys'

const press = (code: string, extra: Partial<KeyEventLike> = {}): KeyEventLike => ({
  type: 'keydown',
  key: code === 'Escape' ? 'Escape' : code === 'Space' ? ' ' : code.replace('Key', '').toLowerCase(),
  code,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  repeat: false,
  ...extra,
})

const context = (extra: Partial<HotkeyContext> = {}): HotkeyContext => ({
  focus: 'other',
  modalOpen: false,
  duckMode: 'toggle',
  presenterRemote: false,
  ...extra,
})

describe('atalhos de teclado', () => {
  it('Espaço = GO, F = Fade All, D = ducking, setas = seleção', () => {
    expect(resolveKeyAction(press('Space'), context())).toBe('go')
    expect(resolveKeyAction(press('KeyF'), context())).toBe('fadeAll')
    expect(resolveKeyAction(press('KeyD'), context())).toBe('duckToggle')
    expect(resolveKeyAction(press('ArrowDown'), context())).toBe('selectNext')
    expect(resolveKeyAction(press('ArrowUp'), context())).toBe('selectPrev')
  })

  it('PANIC só com Shift+Esc; Esc sozinho não faz nada', () => {
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), context())).toBe('panic')
    expect(resolveKeyAction(press('Escape'), context())).toBeNull()
  })

  it('Shift+Esc funciona até digitando num campo ou com o editor aberto', () => {
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), context({ focus: 'text' }))).toBe('panic')
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), context({ modalOpen: true }))).toBe('panic')
  })

  it('digitando num campo de texto, nenhum outro atalho age', () => {
    for (const code of ['Space', 'KeyF', 'KeyD', 'ArrowDown']) {
      expect(resolveKeyAction(press(code), context({ focus: 'text' }))).toBeNull()
    }
  })

  it('com o editor (modal) aberto, nenhum outro atalho age', () => {
    expect(resolveKeyAction(press('Space'), context({ modalOpen: true }))).toBeNull()
    expect(resolveKeyAction(press('KeyF'), context({ modalOpen: true }))).toBeNull()
  })

  it('repetição automática é ignorada: segurar Espaço não dispara várias cues', () => {
    expect(resolveKeyAction(press('Space', { repeat: true }), context())).toBeNull()
    expect(resolveKeyAction(press('KeyD', { repeat: true }), context({ duckMode: 'push' }))).toBeNull()
  })

  it('Ctrl, Alt e Cmd ficam com o navegador (Ctrl+F, Ctrl+D...)', () => {
    expect(resolveKeyAction(press('KeyF', { ctrlKey: true }), context())).toBeNull()
    expect(resolveKeyAction(press('KeyD', { metaKey: true }), context())).toBeNull()
    expect(resolveKeyAction(press('Space', { altKey: true }), context())).toBeNull()
  })

  it('push-to-duck: apertar D abaixa, soltar devolve — soltar vale até com foco em campo', () => {
    const push = context({ duckMode: 'push' })
    expect(resolveKeyAction(press('KeyD'), push)).toBe('duckPress')
    expect(resolveKeyAction(press('KeyD', { type: 'keyup' }), push)).toBe('duckRelease')
    expect(resolveKeyAction(press('KeyD', { type: 'keyup' }), { ...push, focus: 'text' })).toBe('duckRelease')
    expect(resolveKeyAction(press('KeyD', { type: 'keyup' }), context())).toBeNull()
  })

  it('pads: 1–9, 0, Q, W viram os slots 0–11 do banco à mostra', () => {
    const keys = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'KeyQ', 'KeyW']
    keys.forEach((code, slot) => {
      const action = resolveKeyAction(press(code), context())
      expect(action).toBe(`pad:${slot}`)
      expect(action && padSlotOf(action)).toBe(slot)
    })
  })

  it('teclado numérico também dispara pads', () => {
    expect(resolveKeyAction(press('Numpad1'), context())).toBe('pad:0')
    expect(resolveKeyAction(press('Numpad0'), context())).toBe('pad:9')
  })

  it('pads seguem as mesmas travas: campo de texto, modal, repetição e Ctrl', () => {
    expect(resolveKeyAction(press('Digit1'), context({ focus: 'text' }))).toBeNull()
    expect(resolveKeyAction(press('Digit1'), context({ modalOpen: true }))).toBeNull()
    expect(resolveKeyAction(press('Digit1', { repeat: true }), context())).toBeNull()
    expect(resolveKeyAction(press('KeyW', { ctrlKey: true }), context())).toBeNull()
    expect(padSlotOf('go')).toBeNull()
  })

  it('F1 e "?" abrem o guia (no ABNT2 e no americano), mas não com foco em campo ou janela aberta', () => {
    expect(resolveKeyAction(press('F1'), context())).toBe('help')
    expect(resolveKeyAction(press('Slash', { key: '?', shiftKey: true }), context())).toBe('help')
    expect(resolveKeyAction(press('IntlRo', { key: '?', shiftKey: true }), context())).toBe('help')
    expect(resolveKeyAction(press('F1'), context({ focus: 'text' }))).toBeNull()
    expect(resolveKeyAction(press('F1'), context({ modalOpen: true }))).toBeNull()
  })

  it('setas com foco num slider continuam mexendo no slider', () => {
    expect(resolveKeyAction(press('ArrowUp'), context({ focus: 'range' }))).toBeNull()
    expect(resolveKeyAction(press('Space'), context({ focus: 'range' }))).toBe('go')
  })
})

describe('passador de slides (PageDown/PageUp)', () => {
  const remote = (extra: Partial<HotkeyContext> = {}): HotkeyContext => context({ presenterRemote: true, ...extra })
  const pageDown = (extra: Partial<KeyEventLike> = {}): KeyEventLike => press('PageDown', { key: 'PageDown', ...extra })
  const pageUp = (extra: Partial<KeyEventLike> = {}): KeyEventLike => press('PageUp', { key: 'PageUp', ...extra })

  it('ligado: PageDown = TOCAR, PageUp = seleciona a faixa anterior', () => {
    expect(resolveKeyAction(pageDown(), remote())).toBe('go')
    expect(resolveKeyAction(pageUp(), remote())).toBe('selectPrev')
  })

  it('desligado (padrão): as duas teclas ficam com o navegador', () => {
    expect(resolveKeyAction(pageDown(), context())).toBeNull()
    expect(resolveKeyAction(pageUp(), context())).toBeNull()
  })

  it('ligado, segue as mesmas travas: campo de texto, janela aberta, repetição e Ctrl/Alt/Cmd', () => {
    for (const key of [pageDown, pageUp]) {
      expect(resolveKeyAction(key(), remote({ focus: 'text' }))).toBeNull()
      expect(resolveKeyAction(key(), remote({ modalOpen: true }))).toBeNull()
      expect(resolveKeyAction(key({ repeat: true }), remote())).toBeNull()
      expect(resolveKeyAction(key({ ctrlKey: true }), remote())).toBeNull()
      expect(resolveKeyAction(key({ altKey: true }), remote())).toBeNull()
      expect(resolveKeyAction(key({ metaKey: true }), remote())).toBeNull()
    }
  })

  it('ligado, age até com foco num slider (o clique do passador não mexe no volume)', () => {
    expect(resolveKeyAction(pageDown(), remote({ focus: 'range' }))).toBe('go')
    expect(resolveKeyAction(pageUp(), remote({ focus: 'range' }))).toBe('selectPrev')
  })

  it('com o passador ligado, Shift+Esc continua parando tudo', () => {
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), remote({ focus: 'text' }))).toBe('panic')
  })
})
