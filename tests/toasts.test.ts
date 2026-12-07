import { beforeEach, describe, expect, it } from 'vitest'
import { useUiStore } from '../src/store/uiStore'

describe('avisos: fechar', () => {
  beforeEach(() => useUiStore.setState({ toasts: [] }))

  it('dismissToast tira só o aviso pedido, na hora (erro e aviso que fica incluídos)', () => {
    const ui = useUiStore.getState()
    ui.pushToast('error', 'Falhou')
    ui.pushToast('warning', 'Atenção', true)
    ui.pushToast('info', 'Pronto')
    const [pronto, atencao, falhou] = useUiStore.getState().toasts
    useUiStore.getState().dismissToast(atencao.id)
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Pronto', 'Falhou'])
    useUiStore.getState().dismissToast(falhou.id)
    useUiStore.getState().dismissToast(pronto.id)
    expect(useUiStore.getState().toasts).toEqual([])
  })
})
