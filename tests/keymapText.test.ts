import { describe, expect, it } from 'vitest'
import { DEFAULT_KEYMAP, type KeyMap } from '../src/app/keymap'
import {
  PANIC_WITHOUT_KEY,
  changeMessage,
  demoReadyMessage,
  escapeNote,
  keymapWarning,
  modifierNote,
  numpadNote,
  padKeysForGuide,
  presenterDescription,
  typingNote,
} from '../src/app/keymapText'
import type { KeyBinding } from '../src/app/keyRules'

const bind = (code: string, mods: Partial<Omit<KeyBinding, 'code'>> = {}): KeyBinding => ({
  code,
  shift: false,
  ctrl: false,
  alt: false,
  ...mods,
})

const with_ = (changes: Partial<Record<keyof KeyMap, KeyBinding | null>>): KeyMap => ({ ...DEFAULT_KEYMAP, ...changes })

describe('textos da tela que citam uma tecla mostram a tecla atual', () => {
  it('passador de slides (Ajustes): o texto de hoje com as teclas padrão; trocadas, as novas; sem tecla, diz', () => {
    expect(presenterDescription(DEFAULT_KEYMAP)).toBe('PageDown toca a próxima faixa; PageUp volta a seleção.')
    expect(presenterDescription(with_({ remoteGo: bind('KeyB'), remotePrev: bind('KeyB', { shift: true }) }))).toBe(
      'B toca a próxima faixa; Shift + B volta a seleção.',
    )
    expect(presenterDescription(with_({ remoteGo: null }))).toBe('Tocar pelo passador está sem tecla; PageUp volta a seleção.')
    expect(presenterDescription(with_({ remotePrev: null }))).toBe('PageDown toca a próxima faixa; voltar pelo passador está sem tecla.')
  })

  it('demonstração pronta: o texto de hoje com as teclas padrão; trocadas, as novas', () => {
    expect(demoReadyMessage(DEFAULT_KEYMAP)).toBe(
      'Demonstração pronta: ative o áudio e aperte Espaço para tocar. Efeitos nas teclas 1, 2 e 3.',
    )
    expect(demoReadyMessage(with_({ go: bind('Enter'), 'pad:1': bind('KeyZ') }))).toBe(
      'Demonstração pronta: ative o áudio e aperte Enter para tocar. Efeitos nas teclas 1, Z e 3.',
    )
    expect(demoReadyMessage(with_({ go: null, 'pad:2': null }))).toBe(
      'Demonstração pronta: ative o áudio e clique em TOCAR. Os efeitos estão na mesa de efeitos.',
    )
  })

  it('guia, efeitos: a forma curta de hoje com as teclas padrão; trocadas, as 12 na ordem da grade', () => {
    expect(padKeysForGuide(DEFAULT_KEYMAP)).toEqual(['1', '…', '9', '0', 'Q', 'W'])
    expect(padKeysForGuide(with_({ 'pad:0': bind('KeyZ'), 'pad:11': null }))).toEqual([
      'Z', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'Q', '—',
    ])
  })

  it('guia, teclado numérico: avisa a tecla Num dada a outra ação', () => {
    expect(numpadNote(DEFAULT_KEYMAP)).toBe('Teclado numérico: os 10 primeiros')
    expect(numpadNote(with_({ go: bind('Numpad5') }))).toBe('Teclado numérico: os 10 primeiros, menos Num 5, que é de outro atalho')
    expect(numpadNote(with_({ go: bind('Numpad5'), duck: bind('Numpad0'), panic: bind('Numpad9', { ctrl: true }) }))).toBe(
      'Teclado numérico: os 10 primeiros, menos Num 5 e Num 0, que são de outros atalhos',
    )
  })

  it('guia, travas: Esc, campos de texto e Ctrl/Alt pela tecla atual', () => {
    expect(escapeNote(DEFAULT_KEYMAP)).toBe('Esc sozinho não faz nada: o Parar tudo exige o Shift junto.')
    expect(escapeNote(with_({ panic: bind('F9') }))).toBe('Esc sozinho não faz nada.')

    expect(typingNote(DEFAULT_KEYMAP)).toBe(
      'Enquanto você digita num campo ou com uma janela aberta, os atalhos não agem. Só o Parar tudo funciona sempre (e, no editor de uma faixa ou de um efeito, também Desfazer e Refazer).',
    )
    expect(typingNote(with_({ panic: bind('KeyP', { shift: true }) }))).toBe(
      'Enquanto você digita num campo ou com uma janela aberta, os atalhos não agem. O Parar tudo (Shift + P) age com janela aberta, mas não enquanto você digita: a tecla dele escreve ou edita texto. No editor de uma faixa ou de um efeito, Desfazer e Refazer também valem.',
    )
    expect(typingNote(with_({ panic: null }))).toBe(
      'Enquanto você digita num campo ou com uma janela aberta, os atalhos não agem. No editor de uma faixa ou de um efeito, Desfazer e Refazer também valem.',
    )

    expect(modifierNote(DEFAULT_KEYMAP)).toMatch(/^Teclas com Ctrl, Alt ou Cmd ficam com o navegador, menos Desfazer, Refazer e Imprimir\. /)
    expect(modifierNote(with_({ go: bind('KeyG', { ctrl: true }) }))).toMatch(
      /^Teclas com Ctrl, Alt ou Cmd ficam com o navegador, menos Desfazer, Refazer, Imprimir e as que você escolheu para os atalhos\. /,
    )
  })

  it('Parar tudo sem tecla gera o aviso', () => {
    expect(keymapWarning(DEFAULT_KEYMAP)).toBeNull()
    expect(keymapWarning(with_({ panic: null }))).toBe(PANIC_WITHOUT_KEY)
    expect(PANIC_WITHOUT_KEY).toContain('Parar tudo está sem tecla')
  })

  it('aviso da troca: a tecla nova e, no conflito, qual ação ficou sem tecla', () => {
    expect(changeMessage('go', bind('KeyG'), null)).toBe('"Tocar" agora é G.')
    expect(changeMessage('go', bind('KeyD'), 'duck')).toBe('"Tocar" agora é D. "Microfone" ficou sem tecla.')
    expect(changeMessage('pad:0', bind('Escape', { shift: true }), 'panic')).toBe(
      '"1º efeito" agora é Shift + Esc. "Parar tudo" ficou sem tecla.',
    )
  })
})
