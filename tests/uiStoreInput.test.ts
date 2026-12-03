import { beforeEach, describe, expect, it } from 'vitest'
import { useUiStore } from '../src/store/uiStore'

const ui = () => useUiStore.getState()

describe('uiStore: janela do canal de entrada', () => {
  beforeEach(() => {
    useUiStore.setState({ mode: 'edit', dialog: null, inputDialog: null })
  })

  it('no modo edição abre adicionar, editar e trocar, e dialog fica "input"', () => {
    ui().openInputDialog({ kind: 'add' })
    expect(ui().dialog).toBe('input')
    expect(ui().inputDialog).toEqual({ kind: 'add' })
    ui().openInputDialog({ kind: 'edit', channelId: 'a' })
    expect(ui().inputDialog).toEqual({ kind: 'edit', channelId: 'a' })
    ui().openInputDialog({ kind: 'swap', channelId: 'a' })
    expect(ui().inputDialog).toEqual({ kind: 'swap', channelId: 'a' })
  })

  it('ao vivo, adicionar e editar não abrem; trocar abre', () => {
    ui().setMode('live')
    ui().openInputDialog({ kind: 'add' })
    expect(ui().dialog).toBeNull()
    ui().openInputDialog({ kind: 'edit', channelId: 'a' })
    expect(ui().dialog).toBeNull()
    expect(ui().inputDialog).toBeNull()
    ui().openInputDialog({ kind: 'swap', channelId: 'a' })
    expect(ui().dialog).toBe('input')
    expect(ui().inputDialog).toEqual({ kind: 'swap', channelId: 'a' })
  })

  it('entrar no ao vivo fecha adicionar/editar e mantém trocar', () => {
    ui().openInputDialog({ kind: 'add' })
    ui().setMode('live')
    expect(ui().dialog).toBeNull()
    expect(ui().inputDialog).toBeNull()

    useUiStore.setState({ mode: 'edit' })
    ui().openInputDialog({ kind: 'edit', channelId: 'a' })
    ui().setMode('live')
    expect(ui().dialog).toBeNull()

    useUiStore.setState({ mode: 'edit' })
    ui().openInputDialog({ kind: 'swap', channelId: 'a' })
    ui().setMode('live')
    expect(ui().dialog).toBe('input')
    expect(ui().inputDialog).toEqual({ kind: 'swap', channelId: 'a' })
  })

  it('fechar limpa o alvo', () => {
    ui().openInputDialog({ kind: 'add' })
    ui().closeDialog()
    expect(ui().dialog).toBeNull()
    expect(ui().inputDialog).toBeNull()
  })
})
