import { describe, expect, it } from 'vitest'
import {
  DEFAULT_KEYMAP,
  PAD_SHORTCUT_IDS,
  assignKey,
  findShortcut,
  padKeyLabel,
  sanitizeKeymap,
  serializeKeymap,
  shortcutName,
  type KeyMap,
} from '../src/app/keymap'
import { bindingRefusal, keyLabel, keyParts, readCapture, worksWhileTyping, type KeyBinding, type PressedKey } from '../src/app/keyRules'
import { MIDI_SHORTCUT_IDS } from '../src/app/midiMap'
import { PADS_PER_BANK } from '../src/domain/defaults'

const bind = (code: string, mods: Partial<Omit<KeyBinding, 'code'>> = {}): KeyBinding => ({
  code,
  shift: false,
  ctrl: false,
  alt: false,
  ...mods,
})

type Press = PressedKey & { repeat: boolean }

const press = (code: string, extra: Partial<Press> = {}): Press => ({
  key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
  code,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  repeat: false,
  ...extra,
})

const with_ = (changes: Partial<Record<keyof KeyMap, KeyBinding | null>>): KeyMap => ({ ...DEFAULT_KEYMAP, ...changes })

describe('mapa padrão: as teclas de hoje', () => {
  it('Espaço, setas, PageDown/PageUp, D, F, Shift+F, Shift+Esc, B e os efeitos em 1–9, 0, Q, W', () => {
    expect(DEFAULT_KEYMAP).toEqual({
      go: bind('Space'),
      selectNext: bind('ArrowDown'),
      selectPrev: bind('ArrowUp'),
      remoteGo: bind('PageDown'),
      remotePrev: bind('PageUp'),
      duck: bind('KeyD'),
      lowerRaiseAll: bind('KeyF'),
      lowerStopAll: bind('KeyF', { shift: true }),
      panic: bind('Escape', { shift: true }),
      projectorBlank: bind('KeyB'),
      'pad:0': bind('Digit1'),
      'pad:1': bind('Digit2'),
      'pad:2': bind('Digit3'),
      'pad:3': bind('Digit4'),
      'pad:4': bind('Digit5'),
      'pad:5': bind('Digit6'),
      'pad:6': bind('Digit7'),
      'pad:7': bind('Digit8'),
      'pad:8': bind('Digit9'),
      'pad:9': bind('Digit0'),
      'pad:10': bind('KeyQ'),
      'pad:11': bind('KeyW'),
    })
    expect(PAD_SHORTCUT_IDS).toHaveLength(PADS_PER_BANK)
  })

  it('o nome de cada tecla na tela: Espaço, Shift + F, ↓, PageDown, 1, Q, Shift + Esc', () => {
    const label = (id: keyof KeyMap): string => keyLabel(DEFAULT_KEYMAP[id] as KeyBinding)
    expect(label('go')).toBe('Espaço')
    expect(label('lowerStopAll')).toBe('Shift + F')
    expect(label('selectNext')).toBe('↓')
    expect(label('selectPrev')).toBe('↑')
    expect(label('remoteGo')).toBe('PageDown')
    expect(label('pad:0')).toBe('1')
    expect(label('pad:10')).toBe('Q')
    expect(label('panic')).toBe('Shift + Esc')
    expect(keyParts(bind('KeyZ', { ctrl: true, shift: true }))).toEqual(['Ctrl', 'Shift', 'Z'])
    expect(keyLabel(bind('F9', { alt: true }))).toBe('Alt + F9')
    expect(keyLabel(bind('Numpad5'))).toBe('Num 5')
    expect(keyLabel(bind('ArrowLeft'))).toBe('←')
    // Pontuação pelo teclado ABNT2; tecla sem nome conhecido aparece pelo código.
    expect(keyLabel(bind('Semicolon'))).toBe('Ç')
    expect(keyLabel(bind('Lang1'))).toBe('Lang1')
  })

  it('nome das ações e tecla dos efeitos pela posição na grade', () => {
    expect(shortcutName('go')).toBe('Tocar')
    expect(shortcutName('panic')).toBe('Parar tudo')
    expect(shortcutName('pad:0')).toBe('1º efeito')
    expect(shortcutName('pad:11')).toBe('12º efeito')
    expect(padKeyLabel(DEFAULT_KEYMAP, 9)).toBe('0')
    expect(padKeyLabel(with_({ 'pad:9': null }), 9)).toBe('')
    expect(padKeyLabel(DEFAULT_KEYMAP, 12)).toBe('')
  })
})

describe('trocar uma tecla e o conflito', () => {
  it('trocar: a ação fica com a tecla nova e nenhuma outra muda', () => {
    const { map, lost } = assignKey(DEFAULT_KEYMAP, 'go', bind('KeyG'))
    expect(lost).toBeNull()
    expect(map).toEqual(with_({ go: bind('KeyG') }))
    expect(DEFAULT_KEYMAP.go).toEqual(bind('Space'))
  })

  it('conflito: a tecla sai da outra ação, que fica sem tecla', () => {
    const { map, lost } = assignKey(DEFAULT_KEYMAP, 'go', bind('KeyD'))
    expect(lost).toBe('duck')
    expect(map).toEqual(with_({ go: bind('KeyD'), duck: null }))
  })

  it('a tecla de agora de novo: nada muda', () => {
    const result = assignKey(DEFAULT_KEYMAP, 'duck', bind('KeyD'))
    expect(result).toEqual({ map: DEFAULT_KEYMAP, lost: null })
    expect(result.map).toBe(DEFAULT_KEYMAP)
  })

  it('o modificador faz parte da tecla: Shift+Espaço não tira o Espaço do Tocar; Shift+Esc sai do Parar tudo', () => {
    expect(assignKey(DEFAULT_KEYMAP, 'selectNext', bind('Space', { shift: true })).lost).toBeNull()
    expect(assignKey(DEFAULT_KEYMAP, 'go', bind('Escape', { shift: true }))).toEqual({
      map: with_({ go: bind('Escape', { shift: true }), panic: null }),
      lost: 'panic',
    })
  })
})

describe('a ação da tecla apertada (findShortcut)', () => {
  const map = with_({ go: bind('KeyG'), selectNext: bind('KeyG', { ctrl: true }), panic: bind('F9') })

  it('pela tecla exata, com os modificadores dela', () => {
    expect(findShortcut(map, press('KeyG'))).toBe('go')
    expect(findShortcut(map, press('KeyG', { ctrlKey: true }))).toBe('selectNext')
    expect(findShortcut(map, press('KeyG', { altKey: true }))).toBeNull()
    expect(findShortcut(map, press('Space'))).toBeNull()
  })

  it('Shift junto de uma tecla sem modificador vale a ação dela, se o Shift + tecla não for de outra', () => {
    expect(findShortcut(DEFAULT_KEYMAP, press('Space', { shiftKey: true }))).toBe('go')
    expect(findShortcut(DEFAULT_KEYMAP, press('Digit1', { shiftKey: true }))).toBe('pad:0')
    expect(findShortcut(DEFAULT_KEYMAP, press('KeyF', { shiftKey: true }))).toBe('lowerStopAll')
    expect(findShortcut(map, press('KeyG', { shiftKey: true, ctrlKey: true }))).toBeNull()
  })

  it('Parar tudo: outro modificador junto não o impede; Cmd/Windows só vale para ele', () => {
    expect(findShortcut(DEFAULT_KEYMAP, press('Escape', { shiftKey: true, ctrlKey: true }))).toBe('panic')
    expect(findShortcut(DEFAULT_KEYMAP, press('Escape', { shiftKey: true, metaKey: true }))).toBe('panic')
    expect(findShortcut(map, press('F9', { shiftKey: true }))).toBe('panic')
    expect(findShortcut(DEFAULT_KEYMAP, press('Space', { metaKey: true }))).toBeNull()
    // Esc sozinho nunca dispara nada.
    expect(findShortcut(DEFAULT_KEYMAP, press('Escape'))).toBeNull()
  })

  it('AltGr (Ctrl + Alt) nunca é atalho, menos o Parar tudo numa tecla que não escreve (Esc, F)', () => {
    expect(findShortcut(DEFAULT_KEYMAP, press('KeyQ', { ctrlKey: true, altKey: true }))).toBeNull()
    expect(findShortcut(DEFAULT_KEYMAP, press('KeyD', { ctrlKey: true, altKey: true }))).toBeNull()
    expect(findShortcut(DEFAULT_KEYMAP, press('Escape', { shiftKey: true, ctrlKey: true, altKey: true }))).toBe('panic')
    expect(findShortcut(map, press('F9', { ctrlKey: true, altKey: true }))).toBe('panic')
    // Numa tecla que escreve, o AltGr escreve um símbolo: nem o Parar tudo.
    expect(findShortcut(with_({ panic: bind('KeyP', { shift: true }) }), press('KeyP', { shiftKey: true, ctrlKey: true, altKey: true }))).toBeNull()
  })
})

describe('Parar tudo num campo de texto: só tecla que não escreve nem edita texto (worksWhileTyping)', () => {
  it('Esc, F2–F24 e Pause, com qualquer modificador: valem', () => {
    for (const key of [bind('Escape', { shift: true }), bind('Escape', { ctrl: true }), bind('F9'), bind('F2', { shift: true }), bind('F24'), bind('Pause')]) {
      expect(worksWhileTyping(key), keyLabel(key)).toBe(true)
    }
  })

  it('Ctrl ou Alt + tecla que não é comando de edição: valem', () => {
    for (const key of [bind('KeyG', { ctrl: true }), bind('KeyP', { alt: true }), bind('Digit1', { ctrl: true, shift: true }), bind('Space', { ctrl: true })]) {
      expect(worksWhileTyping(key), keyLabel(key)).toBe(true)
    }
  })

  it('Shift + caractere, caractere sozinho e as teclas e comandos de edição: não valem', () => {
    const typing = [
      bind('KeyP', { shift: true }),
      bind('KeyP'),
      bind('Digit1', { shift: true }),
      bind('Space'),
      bind('Space', { shift: true }),
      bind('Semicolon'),
      bind('Numpad5'),
      bind('Backspace'),
      bind('Delete'),
      bind('Enter'),
      bind('ArrowLeft'),
      bind('ArrowLeft', { shift: true }),
      bind('Home'),
      bind('End', { shift: true }),
      bind('PageDown'),
      bind('KeyA', { ctrl: true }),
      bind('KeyC', { ctrl: true }),
      bind('KeyV', { ctrl: true, shift: true }),
      bind('KeyX', { ctrl: true }),
      bind('ArrowRight', { ctrl: true }),
      bind('Backspace', { ctrl: true }),
      bind('Delete', { alt: true }),
      bind('Home', { ctrl: true }),
      bind('Insert', { shift: true }),
      bind('CapsLock'),
    ]
    for (const key of typing) expect(worksWhileTyping(key), keyLabel(key)).toBe(false)
  })
})

describe('apertar a tecla nova (readCapture)', () => {
  const refused = (e: Press): string => {
    const result = readCapture(e)
    expect(result.kind, JSON.stringify(e)).toBe('refuse')
    return result.kind === 'refuse' ? result.reason : ''
  }

  it('Esc sozinho cancela; Shift, Ctrl ou Alt sozinhos esperam a tecla; a tecla segurada é ignorada', () => {
    expect(readCapture(press('Escape', { key: 'Escape' }))).toEqual({ kind: 'cancel' })
    expect(readCapture(press('ShiftLeft', { key: 'Shift', shiftKey: true }))).toEqual({ kind: 'wait' })
    expect(readCapture(press('ControlRight', { key: 'Control', ctrlKey: true }))).toEqual({ kind: 'wait' })
    expect(readCapture(press('AltRight', { key: 'AltGraph', ctrlKey: true, altKey: true }))).toEqual({ kind: 'wait' })
    expect(readCapture(press('KeyG', { repeat: true }))).toEqual({ kind: 'wait' })
  })

  it('qualquer outra tecla vira a tecla nova, com os modificadores (até o Shift+Esc do Parar tudo)', () => {
    expect(readCapture(press('KeyG'))).toEqual({ kind: 'key', binding: bind('KeyG') })
    expect(readCapture(press('KeyG', { ctrlKey: true, shiftKey: true }))).toEqual({
      kind: 'key',
      binding: bind('KeyG', { ctrl: true, shift: true }),
    })
    expect(readCapture(press('Escape', { key: 'Escape', shiftKey: true }))).toEqual({
      kind: 'key',
      binding: bind('Escape', { shift: true }),
    })
    expect(readCapture(press('F9'))).toEqual({ kind: 'key', binding: bind('F9') })
    expect(readCapture(press('Enter'))).toEqual({ kind: 'key', binding: bind('Enter') })
  })

  it('teclas reservadas são recusadas, com a explicação', () => {
    expect(refused(press('Tab', { key: 'Tab' }))).toContain('Tab')
    expect(refused(press('Tab', { key: 'Tab', shiftKey: true }))).toContain('Tab')
    for (const reload of [
      press('F5'),
      press('F5', { shiftKey: true }),
      press('KeyR', { ctrlKey: true }),
      press('KeyR', { key: 'R', ctrlKey: true, shiftKey: true }),
      press('BrowserRefresh'),
    ]) {
      expect(refused(reload)).toContain('recarrega')
    }
    expect(refused(press('KeyP', { ctrlKey: true }))).toContain('Imprimir')
    expect(refused(press('KeyP', { key: 'P', ctrlKey: true, shiftKey: true }))).toContain('Imprimir')
    for (const history of [
      press('KeyZ', { ctrlKey: true }),
      press('KeyY', { ctrlKey: true }),
      press('KeyZ', { key: 'Z', ctrlKey: true, shiftKey: true }),
      // QWERTZ: o Z fica na posição do Y.
      press('KeyY', { key: 'z', ctrlKey: true }),
    ]) {
      expect(refused(history)).toContain('Desfazer')
    }
    expect(refused(press('F1'))).toContain('guia')
    expect(refused(press('Slash', { key: '?', shiftKey: true }))).toContain('guia')
    expect(refused(press('IntlRo', { key: '?', shiftKey: true }))).toContain('guia')
    expect(refused(press('KeyQ', { key: '/', ctrlKey: true, altKey: true }))).toContain('AltGr')
    expect(refused(press('KeyK', { metaKey: true }))).toContain('Windows')
    expect(refused(press('', { key: 'Unidentified' }))).toContain('não reconhece')
  })

  it('as mesmas regras valem para uma tecla guardada (bindingRefusal)', () => {
    expect(bindingRefusal(bind('KeyG'))).toBeNull()
    expect(bindingRefusal(bind('Escape', { shift: true }))).toBeNull()
    for (const key of [
      bind('Escape'),
      bind('Tab'),
      bind('F5', { ctrl: true }),
      bind('BrowserRefresh'),
      bind('KeyR', { ctrl: true, shift: true }),
      bind('KeyP', { ctrl: true }),
      bind('KeyZ', { ctrl: true, shift: true }),
      bind('KeyY', { ctrl: true }),
      bind('F1', { shift: true }),
      bind('KeyE', { ctrl: true, alt: true }),
      bind('ShiftLeft', { shift: true }),
    ]) {
      expect(bindingRefusal(key), keyLabel(key)).not.toBeNull()
    }
  })
})

describe('guardar e ler (serializeKeymap e sanitizeKeymap)', () => {
  const changed = (): KeyMap => {
    const first = assignKey(DEFAULT_KEYMAP, 'go', bind('KeyG')).map
    const second = assignKey(first, 'panic', bind('F9')).map
    return assignKey(second, 'pad:0', bind('KeyD')).map
  }

  it('o que foi guardado volta igual, com o "sem tecla"', () => {
    const map = changed()
    expect(map.duck).toBeNull()
    expect(sanitizeKeymap(structuredClone(serializeKeymap(map)))).toEqual(map)
  })

  it('nada guardado ou lixo: as teclas padrão', () => {
    for (const raw of [undefined, null, 'lixo', 5, [], true]) expect(sanitizeKeymap(raw), String(raw)).toEqual(DEFAULT_KEYMAP)
  })

  it('entrada ruim volta ao padrão; as boas ficam; null fica sem tecla; ação desconhecida é ignorada', () => {
    const map = sanitizeKeymap({
      go: { code: 'KeyG' },
      duck: 'KeyM',
      lowerRaiseAll: null,
      lowerStopAll: { code: 'KeyB', shift: 'sim' },
      selectNext: { code: 42 },
      selectPrev: { code: 'Key G!' },
      'pad:3': { code: 'KeyZ', shift: false, ctrl: false, alt: true },
      'pad:12': { code: 'KeyX' },
      fadeAll: { code: 'KeyY' },
    })
    expect(map).toEqual(with_({ go: bind('KeyG'), lowerRaiseAll: null, 'pad:3': bind('KeyZ', { alt: true }) }))
  })

  it('tecla reservada guardada volta ao padrão (Esc sozinho, Tab, F5, Ctrl+P, AltGr, Shift sozinho)', () => {
    const map = sanitizeKeymap({
      panic: { code: 'Escape', shift: false, ctrl: false, alt: false },
      go: { code: 'Tab', shift: false, ctrl: false, alt: false },
      duck: { code: 'F5', shift: false, ctrl: false, alt: false },
      selectNext: { code: 'KeyP', shift: false, ctrl: true, alt: false },
      selectPrev: { code: 'KeyE', shift: false, ctrl: true, alt: true },
      'pad:0': { code: 'ShiftLeft', shift: true, ctrl: false, alt: false },
    })
    expect(map).toEqual(DEFAULT_KEYMAP)
  })

  it('tecla repetida: fica com a primeira guardada; o padrão de outra ação que bate com uma guardada fica sem tecla', () => {
    const map = sanitizeKeymap({
      go: { code: 'KeyG', shift: false, ctrl: false, alt: false },
      selectNext: { code: 'KeyG', shift: false, ctrl: false, alt: false },
      'pad:0': { code: 'KeyD', shift: false, ctrl: false, alt: false },
    })
    expect(map).toEqual(with_({ go: bind('KeyG'), selectNext: null, 'pad:0': bind('KeyD'), duck: null }))
  })
})

describe('Apagar telão', () => {
  it('projectorBlank defaults to KeyB and is in MIDI ids', () => {
    expect(DEFAULT_KEYMAP.projectorBlank).toEqual(bind('KeyB'))
    expect(shortcutName('projectorBlank')).toBe('Apagar telão')
    expect(MIDI_SHORTCUT_IDS).toContain('projectorBlank')
    expect(findShortcut(DEFAULT_KEYMAP, { code: 'KeyB', key: 'b', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })).toBe('projectorBlank')
  })
})
