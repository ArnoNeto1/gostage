import { describe, expect, it } from 'vitest'
import { AUTO_DUCK_CAPTION, dbText, duckCaption, HELD_DUCK_CAPTION, holdText, VOICE_CALIBRATION_HINT, voiceOffMessage } from '../src/app/voiceText'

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
  it('legenda do MICROFONE: automático, segurado ou nada', () => {
    expect(HELD_DUCK_CAPTION).toBe('Voz segurada')
    expect(duckCaption(true, false)).toBe('Automático (voz)')
    expect(duckCaption(false, true)).toBe('Voz segurada')
    expect(duckCaption(false, false)).toBeNull()
  })
  it('dica de calibrar com a música tocando', () => {
    expect(VOICE_CALIBRATION_HINT).toBe('Ajuste com a música tocando: "voz" não pode acender só com o som das caixas.')
  })
  it('aviso ao desligar pelo selo', () => {
    expect(voiceOffMessage('Celebrante')).toBe('Abaixar pela voz desligado em Celebrante')
  })
})
