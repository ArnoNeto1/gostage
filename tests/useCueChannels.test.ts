import { describe, expect, it } from 'vitest'
import { cueChannelsSignature } from '../src/hooks/useCueChannels'
import type { ChannelInfo } from '../src/audio/types'

const channel = (extra: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id: 'ch1',
  cueId: 'c1',
  name: 'Faixa',
  status: 'playing',
  loop: false,
  volume: 1,
  startedAt: 0,
  vamp: 'off',
  lowered: null,
  ...extra,
})

describe('assinatura dos canais da linha', () => {
  it('muda quando só o `lowered` muda (status continua tocando)', () => {
    const base = cueChannelsSignature([channel()], 'c1')
    expect(cueChannelsSignature([channel({ lowered: 'fundo' })], 'c1')).not.toBe(base)
    expect(cueChannelsSignature([channel({ lowered: 'pausa' })], 'c1')).not.toBe(base)
    expect(cueChannelsSignature([channel({ lowered: 'mudo' })], 'c1')).not.toBe(
      cueChannelsSignature([channel({ lowered: 'fundo' })], 'c1'),
    )
    expect(cueChannelsSignature([channel({ lowered: 'fundo' })], 'c1')).not.toBe(base)
  })
  it('só conta os canais da cue; sem canal, vazia', () => {
    expect(cueChannelsSignature([channel({ cueId: 'outra' })], 'c1')).toBe('')
  })
})
