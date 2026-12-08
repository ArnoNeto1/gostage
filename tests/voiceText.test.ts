import { describe, expect, it } from 'vitest'
import { AUTO_DUCK_CAPTION, dbText, holdText } from '../src/app/voiceText'

describe('textos da voz', () => {
  it('dbText mostra o sinal de menos tipográfico', () => {
    expect(dbText(-40)).toBe('\u221240 dB')
    expect(dbText(-10)).toBe('\u221210 dB')
    expect(dbText(0)).toBe('0 dB')
  })
  it('holdText usa vírgula e só mostra decimal quando precisa', () => {
    expect(holdText(1.5)).toBe('1,5 s')
    expect(holdText(0.5)).toBe('0,5 s')
    expect(holdText(5)).toBe('5 s')
  })
  it('legenda do botão automático', () => {
    expect(AUTO_DUCK_CAPTION).toBe('Automático (voz)')
  })
})
