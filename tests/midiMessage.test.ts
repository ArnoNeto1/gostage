import { describe, expect, it } from 'vitest'
import { decodeMidi } from '../src/app/midiMessage'

describe('decodeMidi', () => {
  it('note-on com velocidade vira pressed, canal 1-16', () => {
    expect(decodeMidi(0x99, 36, 100)).toEqual({ kind: 'note', number: 36, channel: 10, pressed: true, value: 100 })
  })
  it('note-on velocidade 0 e note-off soltam', () => {
    expect(decodeMidi(0x99, 36, 0)?.pressed).toBe(false)
    expect(decodeMidi(0x89, 36, 64)?.pressed).toBe(false)
  })
  it('CC: pressed quando valor >= 64', () => {
    expect(decodeMidi(0xb0, 64, 127)).toEqual({ kind: 'cc', number: 64, channel: 1, pressed: true, value: 127 })
    expect(decodeMidi(0xb0, 64, 63)?.pressed).toBe(false)
  })
  it('ignora sistema, pitch bend e dados fora de 0-127', () => {
    expect(decodeMidi(0xf8, 0, 0)).toBeNull()
    expect(decodeMidi(0xe0, 0, 64)).toBeNull()
    expect(decodeMidi(0x90, 128, 64)).toBeNull()
    expect(decodeMidi(0x90, -1, 64)).toBeNull()
  })
})
