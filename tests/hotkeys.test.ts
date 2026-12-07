import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hotkeyContext,
  installHotkeys,
  padSlotOf,
  resolveKeyAction,
  type HotkeyContext,
  type HotkeyScreen,
  type KeyEventLike,
} from '../src/app/hotkeys'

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
  it('Espaço = GO, F = Abaixar/Subir tudo, Shift+F = Abaixar e parar tudo, D = ducking, setas = seleção', () => {
    expect(resolveKeyAction(press('Space'), context())).toBe('go')
    expect(resolveKeyAction(press('KeyF'), context())).toBe('lowerRaiseAll')
    expect(resolveKeyAction(press('KeyF', { shiftKey: true }), context())).toBe('lowerStopAll')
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

describe('recarregar a página (F5 do passador, Ctrl+R): nunca com o passador ligado ou ao vivo', () => {
  const f5 = (extra: Partial<KeyEventLike> = {}): KeyEventLike => press('F5', { key: 'F5', ...extra })
  const ctrlR = (extra: Partial<KeyEventLike> = {}): KeyEventLike => press('KeyR', { key: 'r', ctrlKey: true, ...extra })
  const reloadKeys = (): KeyEventLike[] => [
    f5(),
    f5({ shiftKey: true }),
    f5({ ctrlKey: true }),
    ctrlR(),
    ctrlR({ shiftKey: true, key: 'R' }),
    ctrlR({ ctrlKey: false, metaKey: true }),
    ctrlR({ ctrlKey: false, metaKey: true, shiftKey: true, key: 'R' }),
    press('BrowserRefresh', { key: 'BrowserRefresh' }),
  ]

  it('passador ligado ou ao vivo: F5, Shift+F5, Ctrl+R, Ctrl+Shift+R, Cmd+R e a tecla de recarregar só são engolidas', () => {
    for (const ctx of [context({ presenterRemote: true }), context({ live: true })]) {
      for (const key of reloadKeys()) expect(resolveKeyAction(key, ctx), JSON.stringify(key)).toBe('swallow')
    }
  })

  it('vale com qualquer foco, com janela aberta e segurando a tecla', () => {
    const remote = context({ presenterRemote: true })
    for (const key of reloadKeys()) {
      expect(resolveKeyAction(key, { ...remote, focus: 'text' })).toBe('swallow')
      expect(resolveKeyAction(key, { ...remote, focus: 'range' })).toBe('swallow')
      expect(resolveKeyAction(key, { ...remote, modalOpen: true })).toBe('swallow')
      expect(resolveKeyAction(key, { ...remote, modalOpen: true, editorOpen: true, focus: 'text' })).toBe('swallow')
      expect(resolveKeyAction({ ...key, repeat: true }, remote)).toBe('swallow')
    }
  })

  it('modo edição sem passador: F5 e Ctrl+R continuam com o navegador', () => {
    for (const key of reloadKeys()) expect(resolveKeyAction(key, context())).toBeNull()
  })

  it('soltar a tecla, AltGr+R e R sozinho não são recarregar', () => {
    const live = context({ live: true })
    expect(resolveKeyAction(f5({ type: 'keyup' }), live)).toBeNull()
    expect(resolveKeyAction(ctrlR({ altKey: true }), live)).toBeNull()
    expect(resolveKeyAction(press('KeyR', { key: 'r' }), live)).toBeNull()
  })

  it('o passador alterna F5 e Esc: Esc sozinho segue sem fazer nada; Shift+Esc segue parando tudo', () => {
    const both = context({ presenterRemote: true, live: true })
    expect(resolveKeyAction(press('Escape'), both)).toBeNull()
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), both)).toBe('panic')
  })
})

describe('contexto dos atalhos montado pela tela (hotkeyContext)', () => {
  const screen = (extra: Partial<HotkeyScreen> = {}): HotkeyScreen => ({
    mode: 'edit',
    editingCueId: null,
    editingPadId: null,
    dialog: null,
    library: null,
    separationDialog: false,
    presenterRemote: false,
    ...extra,
  })

  /** O que GO, a tecla 1 (efeito), Ctrl+Z, Ctrl+Y e Shift+Esc fazem nesta tela, com o foco num botão. */
  const keysOn = (state: HotkeyScreen) => {
    const ctx: HotkeyContext = { ...hotkeyContext(state, 'toggle'), focus: 'other' }
    return {
      go: resolveKeyAction(press('Space'), ctx),
      pad: resolveKeyAction(press('Digit1'), ctx),
      undo: resolveKeyAction(press('KeyZ', { ctrlKey: true }), ctx),
      redo: resolveKeyAction(press('KeyY', { ctrlKey: true }), ctx),
      panic: resolveKeyAction(press('Escape', { shiftKey: true }), ctx),
    }
  }

  const LOCKED = { go: null, pad: null, undo: null, redo: null, panic: 'panic' }

  it('sem janela: GO, efeitos e Desfazer/Refazer agem', () => {
    expect(keysOn(screen())).toEqual({ go: 'go', pad: 'pad:0', undo: 'undo', redo: 'redo', panic: 'panic' })
  })

  it('biblioteca de efeitos aberta: GO, efeitos e Ctrl+Z/Y não agem; Shift+Esc (PANIC) age', () => {
    expect(keysOn(screen({ library: { kind: 'cue' } }))).toEqual(LOCKED)
    expect(keysOn(screen({ library: { kind: 'pad', bank: 'B', slot: 4 } }))).toEqual(LOCKED)
  })

  it('biblioteca aberta sobre o editor do efeito: o editor deixaria Ctrl+Z/Y valer, a biblioteca não', () => {
    expect(keysOn(screen({ editingPadId: 'pad-1' }))).toEqual({ go: null, pad: null, undo: 'undo', redo: 'redo', panic: 'panic' })
    expect(keysOn(screen({ editingPadId: 'pad-1', library: { kind: 'pad', bank: 'A', slot: 0 } }))).toEqual(LOCKED)
  })

  it('as outras janelas também travam tudo menos o PANIC', () => {
    expect(keysOn(screen({ dialog: 'events' }))).toEqual(LOCKED)
  })

  it('janela da separação de voz (fora do uiStore): Espaço não toca a próxima faixa, nada além do PANIC age', () => {
    expect(keysOn(screen({ separationDialog: true }))).toEqual(LOCKED)
  })

  it('repassa o modo ao vivo, o passador e o modo do abaixar', () => {
    expect(hotkeyContext(screen({ mode: 'live', presenterRemote: true }), 'push')).toEqual({
      modalOpen: false,
      editorOpen: false,
      live: true,
      duckMode: 'push',
      presenterRemote: true,
    })
  })
})

describe('installHotkeys: a tecla engolida só tem o preventDefault', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Tecla apertada na janela de mentira; devolve o evento (para ver se o navegador ficou sem ela). */
  function keydown(target: EventTarget, key: Partial<KeyEventLike>): Event {
    const event = Object.assign(new Event('keydown', { cancelable: true }), {
      key: '',
      code: '',
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      ...key,
    })
    target.dispatchEvent(event)
    return event
  }

  it('F5 do passador: o navegador não recarrega e nenhuma ação dispara; desligado, o F5 fica com o navegador', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('HTMLElement', class {})
    let presenterRemote = true
    const actions: string[] = []
    const off = installHotkeys(
      (action) => actions.push(action),
      () => ({ modalOpen: false, editorOpen: false, live: false, duckMode: 'toggle', presenterRemote }),
    )
    try {
      expect(keydown(fakeWindow, { key: 'F5', code: 'F5' }).defaultPrevented).toBe(true)
      expect(keydown(fakeWindow, { key: 'F5', code: 'F5', shiftKey: true }).defaultPrevented).toBe(true)
      expect(actions).toEqual([])
      // O PageDown do mesmo passador continua tocando.
      expect(keydown(fakeWindow, { key: 'PageDown', code: 'PageDown' }).defaultPrevented).toBe(true)
      expect(actions).toEqual(['go'])

      presenterRemote = false
      expect(keydown(fakeWindow, { key: 'F5', code: 'F5' }).defaultPrevented).toBe(false)
      expect(actions).toEqual(['go'])
    } finally {
      off()
    }
  })
})
