import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/domain/defaults'
import { sequenceBadge, sequenceLockText, sequenceToggleLabel } from '../src/domain/sequence'

describe('texto da sequência do roteiro', () => {
  it('sem a chave ligada, não há selo nem texto de trava', () => {
    expect(sequenceBadge(DEFAULT_SETTINGS)).toBeNull()
    expect(sequenceLockText(DEFAULT_SETTINGS)).toBeNull()
  })

  it('com a chave ligada, o selo e o texto trazem os segundos do roteiro', () => {
    const on = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceFollowSeconds: 6 }
    expect(sequenceBadge(on)).toBe('Em sequência (6 s)')
    expect(sequenceLockText(on)).toBe('Pelo roteiro em sequência (6 s)')
    expect(sequenceBadge({ ...on, sequenceFollowSeconds: 2.5 })).toBe('Em sequência (2,5 s)')
  })

  it('o botão diz o que o clique faz: ligar, ou desligar com os segundos à vista', () => {
    expect(sequenceToggleLabel(DEFAULT_SETTINGS)).toBe('Tocar em sequência')
    expect(sequenceToggleLabel({ ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceFollowSeconds: 6 })).toBe('Desligar sequência (6 s)')
  })
})
