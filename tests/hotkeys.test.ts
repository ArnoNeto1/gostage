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
  editorOpen: false,
  live: false,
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

describe('Desfazer e Refazer (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z)', () => {
  const ctrl = (code: string, extra: Partial<KeyEventLike> = {}): KeyEventLike => press(code, { ctrlKey: true, ...extra })
  const undo = (extra: Partial<KeyEventLike> = {}): KeyEventLike => ctrl('KeyZ', extra)
  const redoY = (extra: Partial<KeyEventLike> = {}): KeyEventLike => ctrl('KeyY', extra)
  const redoShiftZ = (extra: Partial<KeyEventLike> = {}): KeyEventLike => ctrl('KeyZ', { shiftKey: true, key: 'Z', ...extra })

  it('Ctrl+Z desfaz; Ctrl+Y e Ctrl+Shift+Z refazem; Cmd no Mac também', () => {
    expect(resolveKeyAction(undo(), context())).toBe('undo')
    expect(resolveKeyAction(redoY(), context())).toBe('redo')
    expect(resolveKeyAction(redoShiftZ(), context())).toBe('redo')
    expect(resolveKeyAction(undo({ ctrlKey: false, metaKey: true }), context())).toBe('undo')
    expect(resolveKeyAction(redoShiftZ({ ctrlKey: false, metaKey: true }), context())).toBe('redo')
  })

  it('pela letra produzida: vale no QWERTZ (Z na posição do Y) e em teclado não latino', () => {
    expect(resolveKeyAction(ctrl('KeyY', { key: 'z' }), context())).toBe('undo')
    expect(resolveKeyAction(ctrl('KeyZ', { key: 'я' }), context())).toBe('undo')
  })

  it('ao vivo não agem: nada muda o roteiro', () => {
    for (const key of [undo(), redoY(), redoShiftZ()]) {
      expect(resolveKeyAction(key, context({ live: true }))).toBeNull()
    }
  })

  it('num campo de texto, o Ctrl+Z fica com o próprio campo', () => {
    expect(resolveKeyAction(undo(), context({ focus: 'text' }))).toBeNull()
    expect(resolveKeyAction(redoY(), context({ focus: 'text', editorOpen: true, modalOpen: true }))).toBeNull()
  })

  it('valem com o editor de faixa/efeito aberto (até num slider); com as outras janelas, não', () => {
    const editor = context({ modalOpen: true, editorOpen: true })
    expect(resolveKeyAction(undo(), editor)).toBe('undo')
    expect(resolveKeyAction(redoShiftZ(), { ...editor, focus: 'range' })).toBe('redo')
    expect(resolveKeyAction(undo(), context({ modalOpen: true }))).toBeNull()
    // Com o editor aberto, os outros atalhos continuam travados.
    expect(resolveKeyAction(press('Space'), editor)).toBeNull()
  })

  it('segurar não repete; Ctrl+Alt (AltGr) nunca é Desfazer', () => {
    expect(resolveKeyAction(undo({ repeat: true }), context())).toBeNull()
    expect(resolveKeyAction(undo({ altKey: true }), context())).toBeNull()
    expect(resolveKeyAction(redoY({ altKey: true }), context())).toBeNull()
  })

  it('Z e Y sem Ctrl não fazem nada; as outras teclas com Ctrl seguem com o navegador', () => {
    expect(resolveKeyAction(press('KeyZ'), context())).toBeNull()
    expect(resolveKeyAction(ctrl('KeyX'), context())).toBeNull()
    expect(resolveKeyAction(ctrl('KeyS'), context())).toBeNull()
  })

  it('Shift+Esc continua parando tudo, até com o editor aberto num campo', () => {
    const typing = context({ modalOpen: true, editorOpen: true, focus: 'text' })
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), typing)).toBe('panic')
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), context({ live: true }))).toBe('panic')
  })
})

describe('Ctrl+P: nunca a impressão do navegador (ela pausa o app inteiro)', () => {
  const ctrlP = (extra: Partial<KeyEventLike> = {}): KeyEventLike => press('KeyP', { ctrlKey: true, key: 'p', ...extra })

  it('vira o Imprimir roteiro em qualquer situação: ao vivo, num campo, com janela, segurando, com Shift ou Cmd', () => {
    expect(resolveKeyAction(ctrlP(), context())).toBe('print')
    expect(resolveKeyAction(ctrlP(), context({ live: true }))).toBe('print')
    expect(resolveKeyAction(ctrlP(), context({ focus: 'text', modalOpen: true, editorOpen: true }))).toBe('print')
    expect(resolveKeyAction(ctrlP({ repeat: true }), context())).toBe('print')
    expect(resolveKeyAction(ctrlP({ shiftKey: true, key: 'P' }), context())).toBe('print')
    expect(resolveKeyAction(ctrlP({ ctrlKey: false, metaKey: true }), context())).toBe('print')
  })

  it('P sozinho e AltGr+P não são o atalho', () => {
    expect(resolveKeyAction(press('KeyP', { key: 'p' }), context())).toBeNull()
    expect(resolveKeyAction(ctrlP({ altKey: true }), context())).toBeNull()
  })
})
