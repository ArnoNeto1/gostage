import { describe, expect, it } from 'vitest'
import { ONLY_ONE_HINT, projectorButtonLabel, screenLabel } from '../src/app/projectorText'

describe('projectorButtonLabel', () => {
  it('fechado', () => expect(projectorButtonLabel(false, false)).toBe('Telão'))
  it('aberto', () => expect(projectorButtonLabel(true, false)).toBe('Telão aberto'))
  it('apagado', () => expect(projectorButtonLabel(true, true)).toBe('Telão apagado'))
  it('apagado com a janela fechada não muda o botão', () => expect(projectorButtonLabel(false, true)).toBe('Telão'))
})

describe('screenLabel', () => {
  it('nome e tamanho', () => {
    expect(screenLabel({ id: 'a', name: 'Projetor Epson', width: 1920, height: 1080, hasApp: false })).toBe('Projetor Epson · 1920×1080')
  })
  it('o monitor do GoStage avisa', () => {
    expect(screenLabel({ id: 'b', name: 'Monitor 1', width: 2560, height: 1440, hasApp: true })).toBe(
      'Monitor 1 · 2560×1440 (este é o do GoStage)',
    )
  })
})

describe('ONLY_ONE_HINT', () => {
  it('texto exato', () => {
    expect(ONLY_ONE_HINT).toBe('Só um monitor ligado. Para usar o projetor, aperte Win+P e escolha Estender.')
  })
})
