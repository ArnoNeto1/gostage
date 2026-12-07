import { beforeEach, describe, expect, it } from 'vitest'
import { captureActive, resolveKeyAction, type HotkeyContext, type KeyEventLike } from '../src/app/hotkeys'
import { DEFAULT_KEYMAP } from '../src/app/keymap'
import { PANIC_KEY_REFUSAL } from '../src/app/keymapText'
import type { KeyBinding } from '../src/app/keyRules'
import { useKeymapStore } from '../src/store/keymapStore'
import { useUiStore } from '../src/store/uiStore'

const keys = () => useKeymapStore.getState()

const bind = (code: string, mods: Partial<Omit<KeyBinding, 'code'>> = {}): KeyBinding => ({
  code,
  shift: false,
  ctrl: false,
  alt: false,
  ...mods,
})

const press = (code: string, extra: Partial<KeyEventLike> = {}): KeyEventLike => ({
  type: 'keydown',
  key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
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
  keymap: keys().map,
  ...extra,
})

beforeEach(() => {
  keys().load(DEFAULT_KEYMAP)
})

describe('trocar a tecla: Trocar → "Aperte a nova tecla…" → vale na hora', () => {
  it('a tecla apertada vira a da ação, a troca acaba e os atalhos já usam a tecla nova', () => {
    keys().startCapture('go')
    expect(keys().capturing).toBe('go')
    keys().captureKey(press('KeyG'))
    expect(keys().capturing).toBeNull()
    expect(keys().map.go).toEqual(bind('KeyG'))
    expect(keys().last?.message).toBe('"Tocar" agora é G.')
    expect(resolveKeyAction(press('KeyG'), context())).toBe('go')
    expect(resolveKeyAction(press('Space'), context())).toBeNull()
  })

  it('Esc cancela sem mudar nada; Shift sozinho espera a tecla', () => {
    keys().startCapture('lowerStopAll')
    keys().captureKey(press('ShiftLeft', { key: 'Shift', shiftKey: true }))
    expect(keys().capturing).toBe('lowerStopAll')
    keys().captureKey(press('Escape', { key: 'Escape' }))
    expect(keys().capturing).toBeNull()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    expect(keys().last).toBeNull()
  })

  it('tecla reservada: recusada com a explicação, e a troca continua esperando outra tecla', () => {
    keys().startCapture('go')
    keys().captureKey(press('F5', { key: 'F5' }))
    expect(keys().capturing).toBe('go')
    expect(keys().refusal).toContain('recarrega')
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    keys().captureKey(press('KeyG'))
    expect(keys().refusal).toBeNull()
    expect(keys().map.go).toEqual(bind('KeyG'))
  })

  it('a troca só age com a janela de trocar teclas aberta', () => {
    expect(captureActive('go', 'keys')).toBe(true)
    expect(captureActive('go', 'shortcuts')).toBe(false)
    expect(captureActive('go', null)).toBe(false)
    expect(captureActive(null, 'keys')).toBe(false)
  })
})

describe('conflito, Desfazer e Restaurar padrões', () => {
  it('a tecla de outra ação sai dela; o aviso diz qual ficou sem tecla; Desfazer devolve', () => {
    keys().startCapture('go')
    keys().captureKey(press('KeyD'))
    expect(keys().map.go).toEqual(bind('KeyD'))
    expect(keys().map.duck).toBeNull()
    expect(keys().last?.message).toBe('"Tocar" agora é D. "Microfone" ficou sem tecla.')
    expect(resolveKeyAction(press('KeyD'), context())).toBe('go')

    keys().undo()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    expect(keys().last).toBeNull()
    expect(resolveKeyAction(press('KeyD'), context())).toBe('duckToggle')
  })

  it('a tecla atual do Parar tudo não vai para outra ação: recusa com explicação', () => {
    keys().startCapture('pad:0')
    keys().captureKey(press('Escape', { key: 'Escape', shiftKey: true }))
    expect(keys().refusal).toBe(PANIC_KEY_REFUSAL)
    expect(PANIC_KEY_REFUSAL).toBe('Essa é a tecla do Parar tudo. Para usá-la aqui, troque antes a tecla do Parar tudo.')
    expect(keys().capturing).toBe('pad:0')
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    expect(keys().last).toBeNull()
    // Troca o Parar tudo antes: aí a tecla antiga fica livre para outra ação.
    keys().startCapture('panic')
    keys().captureKey(press('F9'))
    keys().startCapture('pad:0')
    keys().captureKey(press('Escape', { key: 'Escape', shiftKey: true }))
    expect(keys().map['pad:0']).toEqual(bind('Escape', { shift: true }))
    expect(keys().map.panic).toEqual(bind('F9'))
  })

  it('o Parar tudo pode receber a própria tecla de novo, e uma tecla livre vai normalmente', () => {
    keys().startCapture('panic')
    keys().captureKey(press('Escape', { key: 'Escape', shiftKey: true }))
    expect(keys().refusal).toBeNull()
    expect(keys().capturing).toBeNull()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    keys().startCapture('go')
    keys().captureKey(press('KeyG'))
    expect(keys().map.go).toEqual(bind('KeyG'))
  })

  it('Restaurar padrões volta tudo como hoje; Desfazer devolve as teclas trocadas', () => {
    keys().startCapture('go')
    keys().captureKey(press('KeyG'))
    keys().startCapture('panic')
    keys().captureKey(press('F9'))
    const changed = keys().map
    keys().restoreDefaults()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    expect(keys().last?.message).toBe('As teclas voltaram ao padrão.')
    keys().undo()
    expect(keys().map).toEqual(changed)
  })

  it('a mesma tecla de novo ou restaurar sem nada trocado: nada a desfazer', () => {
    keys().startCapture('duck')
    keys().captureKey(press('KeyD'))
    expect(keys().capturing).toBeNull()
    expect(keys().last).toBeNull()
    keys().restoreDefaults()
    expect(keys().last).toBeNull()
  })

  it('fechar a janela acaba a troca em andamento e esquece o Desfazer', () => {
    keys().startCapture('go')
    keys().captureKey(press('KeyG'))
    keys().startCapture('duck')
    keys().finish()
    expect(keys().capturing).toBeNull()
    expect(keys().last).toBeNull()
    expect(keys().map.go).toEqual(bind('KeyG'))
  })
})

describe('a janela de trocar teclas só no modo edição', () => {
  beforeEach(() => {
    useUiStore.setState({ mode: 'edit', dialog: null })
  })

  it('abre no modo edição; no ao vivo não abre, e entrar no ao vivo a fecha', () => {
    useUiStore.getState().openDialog('keys')
    expect(useUiStore.getState().dialog).toBe('keys')
    useUiStore.getState().setMode('live')
    expect(useUiStore.getState().dialog).toBeNull()
    useUiStore.getState().openDialog('keys')
    expect(useUiStore.getState().dialog).toBeNull()
    // O guia continua abrindo no ao vivo (mostra as teclas; trocar, só no modo edição).
    useUiStore.getState().openDialog('shortcuts')
    expect(useUiStore.getState().dialog).toBe('shortcuts')
  })
})
