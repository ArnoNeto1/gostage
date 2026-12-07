import { afterEach, describe, expect, it, vi } from 'vitest'
import { installHotkeys, resolveKeyAction, type HotkeyContext, type KeyEventLike } from '../src/app/hotkeys'
import { DEFAULT_KEYMAP, type KeyMap } from '../src/app/keymap'
import type { KeyBinding } from '../src/app/keyRules'

// Atalhos com as teclas do operador (o mapa): o despachante, o Parar tudo num campo de texto e a troca
// de tecla nos atalhos globais. As teclas padrão estão em tests/hotkeys.test.ts.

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

const bind = (code: string, mods: Partial<Omit<KeyBinding, 'code'>> = {}): KeyBinding => ({
  code,
  shift: false,
  ctrl: false,
  alt: false,
  ...mods,
})

describe('teclas do operador: o despachante usa o mapa', () => {
  const mapped = (changes: Partial<Record<keyof KeyMap, KeyBinding | null>>, extra: Partial<HotkeyContext> = {}): HotkeyContext =>
    context({ keymap: { ...DEFAULT_KEYMAP, ...changes }, ...extra })

  it('com o mapa padrão, as teclas de hoje', () => {
    expect(resolveKeyAction(press('Space'), context({ keymap: DEFAULT_KEYMAP }))).toBe('go')
    expect(resolveKeyAction(press('KeyF', { shiftKey: true }), context({ keymap: DEFAULT_KEYMAP }))).toBe('lowerStopAll')
  })

  it('cada ação dispara pela tecla escolhida; a tecla antiga deixa de agir', () => {
    const ctx = mapped({
      go: bind('KeyG'),
      selectNext: bind('KeyJ'),
      selectPrev: bind('KeyK'),
      duck: bind('KeyM'),
      lowerRaiseAll: bind('KeyB'),
      lowerStopAll: bind('KeyB', { ctrl: true }),
      panic: bind('F9'),
      'pad:0': bind('KeyZ'),
    })
    expect(resolveKeyAction(press('KeyG'), ctx)).toBe('go')
    expect(resolveKeyAction(press('KeyJ'), ctx)).toBe('selectNext')
    expect(resolveKeyAction(press('KeyK'), ctx)).toBe('selectPrev')
    expect(resolveKeyAction(press('KeyM'), ctx)).toBe('duckToggle')
    expect(resolveKeyAction(press('KeyB'), ctx)).toBe('lowerRaiseAll')
    expect(resolveKeyAction(press('KeyB', { ctrlKey: true }), ctx)).toBe('lowerStopAll')
    expect(resolveKeyAction(press('F9', { key: 'F9' }), ctx)).toBe('panic')
    expect(resolveKeyAction(press('KeyZ'), ctx)).toBe('pad:0')
    for (const old of ['Space', 'ArrowDown', 'ArrowUp', 'KeyD', 'KeyF', 'Digit1']) expect(resolveKeyAction(press(old), ctx), old).toBeNull()
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), ctx)).toBeNull()
  })

  it('a tecla com Ctrl ou Alt segue as travas: campo de texto, janela aberta e repetição', () => {
    const ctx = mapped({ go: bind('KeyG', { ctrl: true }) })
    expect(resolveKeyAction(press('KeyG', { ctrlKey: true }), ctx)).toBe('go')
    expect(resolveKeyAction(press('KeyG', { ctrlKey: true }), { ...ctx, focus: 'text' })).toBeNull()
    expect(resolveKeyAction(press('KeyG', { ctrlKey: true }), { ...ctx, modalOpen: true })).toBeNull()
    expect(resolveKeyAction(press('KeyG', { ctrlKey: true, repeat: true }), ctx)).toBeNull()
    expect(resolveKeyAction(press('KeyG'), ctx)).toBeNull()
  })

  it('microfone no modo segurar: apertar a tecla escolhida abaixa, soltar a mesma solta', () => {
    const push = mapped({ duck: bind('KeyM', { shift: true }) }, { duckMode: 'push' })
    expect(resolveKeyAction(press('KeyM', { shiftKey: true }), push)).toBe('duckPress')
    expect(resolveKeyAction(press('KeyM', { type: 'keyup' }), push)).toBe('duckRelease')
    expect(resolveKeyAction(press('KeyM', { type: 'keyup' }), { ...push, focus: 'text' })).toBe('duckRelease')
    expect(resolveKeyAction(press('KeyD', { type: 'keyup' }), push)).toBeNull()
    expect(resolveKeyAction(press('KeyM', { type: 'keyup' }), mapped({ duck: null }, { duckMode: 'push' }))).toBeNull()
  })

  it('microfone no modo segurar: soltar a tecla solta até no meio de uma troca de tecla', () => {
    const capturing = context({ keymap: DEFAULT_KEYMAP, duckMode: 'push', capturing: true, modalOpen: true })
    expect(resolveKeyAction(press('KeyD', { type: 'keyup' }), capturing)).toBe('duckRelease')
    expect(resolveKeyAction(press('KeyD'), capturing)).toBeNull()
  })

  it('passador: a tecla escolhida só age com a opção ligada', () => {
    const ctx = mapped({ remoteGo: bind('KeyN'), remotePrev: bind('KeyN', { shift: true }) })
    expect(resolveKeyAction(press('KeyN'), { ...ctx, presenterRemote: true })).toBe('go')
    expect(resolveKeyAction(press('KeyN', { shiftKey: true }), { ...ctx, presenterRemote: true })).toBe('selectPrev')
    expect(resolveKeyAction(press('KeyN'), ctx)).toBeNull()
    expect(resolveKeyAction(press('PageDown', { key: 'PageDown' }), { ...ctx, presenterRemote: true })).toBeNull()
  })

  it('foco num slider: as teclas que ele usa ficam com ele, menos as do passador', () => {
    const ctx = mapped({ go: bind('ArrowRight'), remoteGo: bind('ArrowLeft') }, { focus: 'range', presenterRemote: true })
    expect(resolveKeyAction(press('ArrowRight'), ctx)).toBeNull()
    expect(resolveKeyAction(press('ArrowRight'), { ...ctx, focus: 'other' })).toBe('go')
    expect(resolveKeyAction(press('ArrowLeft'), ctx)).toBe('go')
  })

  it('teclado numérico: atalho extra dos efeitos, menos a tecla Num dada a outra ação', () => {
    const ctx = mapped({ go: bind('Numpad1'), 'pad:0': bind('KeyZ'), remoteGo: bind('Numpad3') })
    expect(resolveKeyAction(press('Numpad1'), ctx)).toBe('go')
    expect(resolveKeyAction(press('Numpad2'), ctx)).toBe('pad:1')
    // A tecla Num do passador desligado também não vira efeito: a escolha do operador ganha.
    expect(resolveKeyAction(press('Numpad3'), ctx)).toBeNull()
    // O efeito trocou de tecla, mas o atalho extra continua.
    expect(resolveKeyAction(press('Numpad0'), ctx)).toBe('pad:9')
    expect(resolveKeyAction(press('Numpad5', { ctrlKey: true }), ctx)).toBeNull()
  })

  it('teclas fixas não mudam com o mapa: Ctrl+Z, Ctrl+Y, Ctrl+P, F1 e ?', () => {
    const ctx = mapped({ panic: bind('KeyP'), go: bind('KeyZ'), selectNext: bind('Slash', { shift: true }) })
    expect(resolveKeyAction(press('KeyZ', { ctrlKey: true }), ctx)).toBe('undo')
    expect(resolveKeyAction(press('KeyY', { ctrlKey: true }), ctx)).toBe('redo')
    expect(resolveKeyAction(press('KeyP', { ctrlKey: true, key: 'p' }), ctx)).toBe('print')
    expect(resolveKeyAction(press('F1', { key: 'F1' }), ctx)).toBe('help')
    expect(resolveKeyAction(press('Slash', { key: '?', shiftKey: true }), ctx)).toBe('help')
  })

  it('durante a troca de uma tecla nenhuma ação dispara, nem o Parar tudo', () => {
    const capturing = context({ capturing: true })
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), capturing)).toBeNull()
    expect(resolveKeyAction(press('Space'), capturing)).toBeNull()
    expect(resolveKeyAction(press('F5', { key: 'F5' }), { ...capturing, live: true })).toBeNull()
  })
})

describe('Parar tudo num campo de texto: só se a tecla dele não escreve nem edita texto', () => {
  const withPanic = (panic: KeyBinding, extra: Partial<HotkeyContext> = {}): HotkeyContext =>
    context({ keymap: { ...DEFAULT_KEYMAP, panic }, ...extra })

  it('Shift+P e Backspace: não disparam num campo de texto; disparam fora dele, até com janela aberta', () => {
    const shiftP = press('KeyP', { key: 'P', shiftKey: true })
    expect(resolveKeyAction(shiftP, withPanic(bind('KeyP', { shift: true }), { focus: 'text' }))).toBeNull()
    expect(resolveKeyAction(shiftP, withPanic(bind('KeyP', { shift: true }), { focus: 'text', modalOpen: true, editorOpen: true }))).toBeNull()
    expect(resolveKeyAction(shiftP, withPanic(bind('KeyP', { shift: true })))).toBe('panic')
    expect(resolveKeyAction(shiftP, withPanic(bind('KeyP', { shift: true }), { modalOpen: true }))).toBe('panic')
    expect(resolveKeyAction(shiftP, withPanic(bind('KeyP', { shift: true }), { live: true, focus: 'range' }))).toBe('panic')

    const backspace = press('Backspace', { key: 'Backspace' })
    expect(resolveKeyAction(backspace, withPanic(bind('Backspace'), { focus: 'text' }))).toBeNull()
    expect(resolveKeyAction(backspace, withPanic(bind('Backspace')))).toBe('panic')
    expect(resolveKeyAction(backspace, withPanic(bind('Backspace'), { modalOpen: true }))).toBe('panic')
  })

  it('Ctrl+G e F9: disparam até num campo de texto, como o Shift+Esc', () => {
    expect(resolveKeyAction(press('KeyG', { ctrlKey: true }), withPanic(bind('KeyG', { ctrl: true }), { focus: 'text' }))).toBe('panic')
    expect(resolveKeyAction(press('F9', { key: 'F9' }), withPanic(bind('F9'), { focus: 'text', modalOpen: true }))).toBe('panic')
    expect(resolveKeyAction(press('Escape', { shiftKey: true }), context({ keymap: DEFAULT_KEYMAP, focus: 'text' }))).toBe('panic')
  })

  it('Shift+Esc com o AltGr (Ctrl+Alt) junto também para tudo, em qualquer lugar, como sempre', () => {
    const altGrShiftEsc = press('Escape', { shiftKey: true, ctrlKey: true, altKey: true })
    expect(resolveKeyAction(altGrShiftEsc, context({ keymap: DEFAULT_KEYMAP }))).toBe('panic')
    expect(resolveKeyAction(altGrShiftEsc, context({ keymap: DEFAULT_KEYMAP, focus: 'text', modalOpen: true }))).toBe('panic')
    // Numa tecla que escreve, o AltGr escreve um símbolo: não para o evento.
    expect(resolveKeyAction(press('KeyQ', { key: '/', ctrlKey: true, altKey: true }), withPanic(bind('KeyQ')))).toBeNull()
  })

  it('tecla de caractere sozinha: digitar a letra num nome nunca para o evento', () => {
    const p = withPanic(bind('KeyP'))
    expect(resolveKeyAction(press('KeyP'), { ...p, focus: 'text' })).toBeNull()
    expect(resolveKeyAction(press('KeyP', { key: 'P', shiftKey: true }), { ...p, focus: 'text' })).toBeNull()
    expect(resolveKeyAction(press('KeyP'), p)).toBe('panic')
  })

  it('o Parar tudo continua valendo segurando a tecla', () => {
    expect(resolveKeyAction(press('F9', { key: 'F9', repeat: true }), withPanic(bind('F9')))).toBe('panic')
  })
})

describe('installHotkeys: trocando a tecla de um atalho', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function key(target: EventTarget, type: 'keydown' | 'keyup', fields: Partial<KeyEventLike>): Event {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      key: '',
      code: '',
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      ...fields,
    })
    target.dispatchEvent(event)
    return event
  }

  it('a tecla vai só para a troca: nenhuma ação, nem o Parar tudo; o soltar dela também fica com a troca', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('HTMLElement', class {})
    let capturing = true
    const actions: string[] = []
    const captured: string[] = []
    const others: string[] = []
    const off = installHotkeys(
      (action) => actions.push(action),
      () => ({ modalOpen: true, editorOpen: false, live: false, duckMode: 'push', presenterRemote: false, capturing }),
      (pressed) => captured.push(`${pressed.shiftKey ? 'Shift+' : ''}${pressed.code}`),
    )
    // Quem ouve depois dos atalhos (a janela que fecha com Esc, o botão focado) não recebe a tecla da troca.
    fakeWindow.addEventListener('keydown', () => others.push('keydown'))
    fakeWindow.addEventListener('keyup', () => others.push('keyup'))
    try {
      expect(key(fakeWindow, 'keydown', { key: 'Escape', code: 'Escape', shiftKey: true }).defaultPrevented).toBe(true)
      expect(captured).toEqual(['Shift+Escape'])
      expect(actions).toEqual([])
      expect(others).toEqual([])
      capturing = false
      expect(key(fakeWindow, 'keyup', { key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(true)
      expect(others).toEqual([])
      // Acabou a troca: as teclas voltam a agir (soltar o D no modo segurar solta o microfone) e as sem
      // atalho seguem para quem ouve depois.
      key(fakeWindow, 'keyup', { key: 'd', code: 'KeyD' })
      expect(actions).toEqual(['duckRelease'])
      key(fakeWindow, 'keydown', { key: 'x', code: 'KeyX' })
      expect(others).toEqual(['keydown'])
    } finally {
      off()
    }
  })

  it('microfone no modo segurar: soltar a tecla que abaixou solta, no meio da troca ou com a tecla trocada', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('HTMLElement', class {})
    let capturing = false
    let keymap: KeyMap = DEFAULT_KEYMAP
    const actions: string[] = []
    const off = installHotkeys(
      (action) => actions.push(action),
      () => ({ modalOpen: capturing, editorOpen: false, live: false, duckMode: 'push', presenterRemote: false, keymap, capturing }),
      (pressed) => {
        // A janela de troca: G vira a tecla do Microfone.
        if (pressed.code !== 'KeyG') return
        keymap = { ...keymap, duck: bind('KeyG') }
        capturing = false
      },
    )
    const down = (code: string): Event => key(fakeWindow, 'keydown', { key: code.slice(3).toLowerCase(), code })
    const up = (code: string): Event => key(fakeWindow, 'keyup', { key: code.slice(3).toLowerCase(), code })
    try {
      // Segura D, começa a trocar outra tecla e solta D no meio da troca.
      down('KeyD')
      capturing = true
      expect(up('KeyD').defaultPrevented).toBe(true)
      expect(actions).toEqual(['duckPress', 'duckRelease'])

      // Segura D, troca a tecla do Microfone para G (aperta e solta G) e só depois solta D.
      capturing = false
      down('KeyD')
      capturing = true
      down('KeyG')
      up('KeyG')
      up('KeyD')
      expect(actions).toEqual(['duckPress', 'duckRelease', 'duckPress', 'duckRelease'])

      // A janela perdeu o foco segurando a tecla: solta na hora; o soltar que chegar depois não faz nada.
      down('KeyG')
      keymap = { ...keymap, duck: bind('KeyM') }
      fakeWindow.dispatchEvent(new Event('blur'))
      up('KeyG')
      expect(actions).toEqual(['duckPress', 'duckRelease', 'duckPress', 'duckRelease', 'duckPress', 'duckRelease'])
    } finally {
      off()
    }
  })

  it('a janela perde o foco no meio da troca: a troca é cancelada', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('HTMLElement', class {})
    let cancels = 0
    const off = installHotkeys(
      () => undefined,
      () => ({ modalOpen: true, editorOpen: false, live: false, duckMode: 'toggle', presenterRemote: false, capturing: true }),
      () => undefined,
      () => cancels++,
    )
    try {
      fakeWindow.dispatchEvent(new Event('blur'))
      expect(cancels).toBe(1)
    } finally {
      off()
    }
  })

  it('a tecla que disparou um atalho não chega ao elemento focado (um efeito focado pelo clique não toca de novo)', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('HTMLElement', class {})
    const keymap = { ...DEFAULT_KEYMAP, go: bind('Enter'), panic: bind('NumpadEnter') }
    const actions: string[] = []
    const off = installHotkeys(
      (action) => actions.push(action),
      () => ({ modalOpen: false, editorOpen: false, live: true, duckMode: 'toggle', presenterRemote: false, keymap }),
    )
    // O efeito focado ouve a tecla depois dos atalhos (o React fica embaixo da janela) e toca com Enter.
    const focusedPad: string[] = []
    fakeWindow.addEventListener('keydown', (event) => focusedPad.push((event as unknown as KeyEventLike).code))
    try {
      expect(key(fakeWindow, 'keydown', { key: 'Enter', code: 'Enter' }).defaultPrevented).toBe(true)
      key(fakeWindow, 'keydown', { key: 'Enter', code: 'NumpadEnter' })
      expect(actions).toEqual(['go', 'panic'])
      expect(focusedPad).toEqual([])
      // Tecla sem atalho segue para o elemento focado, como sempre.
      key(fakeWindow, 'keydown', { key: 'x', code: 'KeyX' })
      expect(focusedPad).toEqual(['KeyX'])
    } finally {
      off()
    }
  })

  it('a tecla escolhida segurada depois da troca não dispara nada até ser solta (nem o Parar tudo novo)', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('HTMLElement', class {})
    let capturing = true
    const keymap = { ...DEFAULT_KEYMAP, panic: bind('F9') }
    const actions: string[] = []
    const off = installHotkeys(
      (action) => actions.push(action),
      () => ({ modalOpen: false, editorOpen: false, live: false, duckMode: 'toggle', presenterRemote: false, keymap, capturing }),
      () => {
        capturing = false
      },
    )
    try {
      key(fakeWindow, 'keydown', { key: 'F9', code: 'F9' })
      expect(key(fakeWindow, 'keydown', { key: 'F9', code: 'F9', repeat: true }).defaultPrevented).toBe(true)
      expect(actions).toEqual([])
      key(fakeWindow, 'keyup', { key: 'F9', code: 'F9' })
      key(fakeWindow, 'keydown', { key: 'F9', code: 'F9' })
      expect(actions).toEqual(['panic'])

      // O soltar se perdeu (outra janela o recebeu): apertar de novo já vale, nunca fica preso na troca.
      capturing = true
      key(fakeWindow, 'keydown', { key: 'F9', code: 'F9' })
      key(fakeWindow, 'keydown', { key: 'F9', code: 'F9' })
      expect(actions).toEqual(['panic', 'panic'])
    } finally {
      off()
    }
  })
})
