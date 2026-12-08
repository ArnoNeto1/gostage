import { beforeEach, describe, expect, it } from 'vitest'
import { useUiStore } from '../src/store/uiStore'

const ui = () => useUiStore.getState()

describe('uiStore: janela do canal de entrada', () => {
  beforeEach(() => {
    useUiStore.setState({ dialog: null, inputDialog: null })
  })

  it('abre adicionar, editar e trocar, e dialog fica "input"', () => {
    ui().openInputDialog({ kind: 'add' })
    expect(ui().dialog).toBe('input')
    expect(ui().inputDialog).toEqual({ kind: 'add' })
    ui().openInputDialog({ kind: 'edit', channelId: 'a' })
    expect(ui().inputDialog).toEqual({ kind: 'edit', channelId: 'a' })
    ui().openInputDialog({ kind: 'swap', channelId: 'a' })
    expect(ui().inputDialog).toEqual({ kind: 'swap', channelId: 'a' })
  })

  it('fechar limpa o alvo', () => {
    ui().openInputDialog({ kind: 'add' })
    ui().closeDialog()
    expect(ui().dialog).toBeNull()
    expect(ui().inputDialog).toBeNull()
  })
})
