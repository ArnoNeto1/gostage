import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KeyEventLike } from '../src/app/hotkeys'
import { DEFAULT_KEYMAP } from '../src/app/keymap'
import type { KeyBinding } from '../src/app/keyRules'
import * as db from '../src/persistence/db'
import { deleteKv, getKv, setKv } from '../src/persistence/db'
import { keymapWrites, loadKeymap } from '../src/services/keymapPreferences'
import { useKeymapStore } from '../src/store/keymapStore'

// As teclas são preferência desta máquina, para todos os eventos: ficam no kv (nunca no evento nem na cópia).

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

const choose = (id: Parameters<ReturnType<typeof keys>['startCapture']>[0], key: KeyEventLike): void => {
  keys().startCapture(id)
  keys().captureKey(key)
}

beforeEach(async () => {
  await deleteKv('keymap')
  keys().load(DEFAULT_KEYMAP)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('guardar e ler as teclas', () => {
  it('nada guardado: as teclas padrão, e ler não grava nada', async () => {
    const spy = vi.spyOn(db, 'setKv')
    await loadKeymap()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    await keymapWrites()
    expect(spy).not.toHaveBeenCalled()
  })

  it('cada troca fica guardada e volta na próxima vez que o app abre', async () => {
    await loadKeymap()
    choose('go', press('KeyG'))
    choose('pad:0', press('KeyD'))
    await keymapWrites()

    keys().load(DEFAULT_KEYMAP)
    await loadKeymap()
    expect(keys().map.go).toEqual(bind('KeyG'))
    expect(keys().map['pad:0']).toEqual(bind('KeyD'))
    expect(keys().map.duck).toBeNull()
  })

  it('Restaurar padrões e Desfazer também ficam guardados', async () => {
    await loadKeymap()
    choose('panic', press('F9'))
    keys().restoreDefaults()
    await keymapWrites()
    await loadKeymap()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)

    choose('panic', press('F9'))
    keys().undo()
    await keymapWrites()
    await loadKeymap()
    expect(keys().map.panic).toEqual(bind('Escape', { shift: true }))
  })

  it('dado estranho no kv: o que não vale volta ao padrão, o resto fica', async () => {
    await setKv('keymap', 'lixo')
    await loadKeymap()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)

    await setKv('keymap', { go: { code: 'KeyG', shift: false, ctrl: false, alt: false }, panic: { code: 'Escape' }, duck: 7, lowerRaiseAll: null })
    await loadKeymap()
    expect(keys().map).toEqual({ ...DEFAULT_KEYMAP, go: bind('KeyG'), lowerRaiseAll: null })
  })

  it('o guardado é só o mapa de teclas, por ação', async () => {
    await loadKeymap()
    choose('lowerRaiseAll', press('KeyB', { shiftKey: true }))
    await keymapWrites()
    const saved = (await getKv('keymap')) as Record<string, unknown>
    expect(saved.lowerRaiseAll).toEqual(bind('KeyB', { shift: true }))
    expect(saved.go).toEqual(bind('Space'))
    expect(Object.keys(saved)).toHaveLength(22)
  })
})

describe('leitura das teclas que falha', () => {
  it('o banco recusa a leitura: ficam as padrão, avisa, e as trocas seguintes continuam guardadas', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(db, 'getKv').mockRejectedValueOnce(new Error('banco fora'))
    await expect(loadKeymap()).resolves.toBeUndefined()
    expect(keys().map).toEqual(DEFAULT_KEYMAP)
    expect(warn).toHaveBeenCalled()

    choose('go', press('KeyG'))
    await keymapWrites()
    vi.restoreAllMocks()
    expect(((await getKv('keymap')) as Record<string, unknown>).go).toEqual(bind('KeyG'))
  })
})
