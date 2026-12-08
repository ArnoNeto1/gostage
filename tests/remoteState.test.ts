import { describe, expect, it } from 'vitest'
import { buildRemoteState, type RemoteStateInput } from '../src/app/remoteState'
import { topLowerButton } from '../src/app/lowerText'
import { PREVIEW_PREFIX } from '../src/audio/decisions'
import type { ChannelInfo } from '../src/audio/types'

// O estado que o celular mostra: o mesmo TOCAR, Abaixar e Microfone do notebook.

const ch = (cueId: string, over: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id: `ch-${cueId}`,
  cueId,
  name: `Faixa ${cueId}`,
  status: 'playing',
  loop: false,
  volume: 1,
  startedAt: 0,
  vamp: 'off',
  lowered: null,
  ...over,
})

const input = (over: Partial<RemoteStateInput> = {}): RemoteStateInput => ({
  ready: true,
  hasCue: true,
  index: 3,
  total: 12,
  kind: 'music',
  vamp: 'off',
  channels: [],
  timings: {},
  cueNumbers: {},
  waitUntil: null,
  duckActive: false,
  duckAuto: false,
  duckHeld: false,
  ...over,
})

describe('buildRemoteState: TOCAR', () => {
  it('sem próxima e com faixas: Fim do roteiro, desligado', () => {
    const s = buildRemoteState(input({ hasCue: false, index: -1 }), 5)
    expect(s.go.caption.endsWith('Fim do roteiro')).toBe(true)
    expect(s.go.enabled).toBe(false)
    expect(s.hostTime).toBe(5)
    expect(s.v).toBe(1)
  })

  it('lista nomeada abre a legenda', () => {
    const s = buildRemoteState(input({ listName: 'Festa' }), 0)
    expect(s.go.caption.startsWith('Festa · Próxima: faixa 04 de 12')).toBe(true)
    expect(s.go.enabled).toBe(true)
  })

  it('repetindo o trecho: SAIR DA REPETIÇÃO ligado', () => {
    const s = buildRemoteState(input({ vamp: 'repeating', hasCue: false, index: -1 }), 0)
    expect(s.go.action).toBe('SAIR DA REPETIÇÃO')
    expect(s.go.enabled).toBe(true)
  })

  it('áudio desligado: pronto falso', () => {
    const s = buildRemoteState(input({ ready: false }), 0)
    expect(s.ready).toBe(false)
    expect(s.go.enabled).toBe(false)
    expect(s.lowerEnabled).toBe(false)
  })
})

describe('buildRemoteState: microfone', () => {
  it('precedência segurado > automático > ligado > desligado', () => {
    const mic = (duckActive: boolean, duckAuto: boolean, duckHeld: boolean) =>
      buildRemoteState(input({ duckActive, duckAuto, duckHeld }), 0).mic
    expect(mic(false, false, false)).toBe('off')
    expect(mic(true, false, false)).toBe('on')
    expect(mic(true, true, false)).toBe('auto')
    expect(mic(true, true, true)).toBe('held')
    expect(mic(false, false, true)).toBe('held')
    expect(mic(false, true, false)).toBe('auto')
  })
})

describe('buildRemoteState: Abaixar', () => {
  it('igual ao topLowerButton', () => {
    const lowered = [ch('a', { lowered: 'fundo' })]
    for (const channels of [[], [ch('a')], lowered]) {
      expect(buildRemoteState(input({ channels }), 0).lower).toBe(topLowerButton(channels).action)
    }
    expect(buildRemoteState(input({ channels: lowered }), 0).lower).toBe('raise')
  })
})

describe('buildRemoteState: tocando agora', () => {
  it('o canal mais recente que toca, sem a prévia', () => {
    const channels = [
      ch('a', { startedAt: 1, name: 'Velha' }),
      ch('b', { startedAt: 5, name: 'Nova' }),
      ch(`${PREVIEW_PREFIX}x`, { startedAt: 9, name: 'Prévia' }),
      ch('c', { startedAt: 7, status: 'paused', name: 'Pausada' }),
    ]
    const s = buildRemoteState(input({ channels, timings: { b: 42.5 }, cueNumbers: { b: '02' } }), 0)
    expect(s.playing).toEqual({ name: 'Nova', number: '02', remaining: 42.5 })
  })

  it('Infinity ou sem tempo vira null', () => {
    const channels = [ch('a')]
    expect(buildRemoteState(input({ channels, timings: { a: Infinity } }), 0).playing?.remaining).toBeNull()
    expect(buildRemoteState(input({ channels }), 0).playing?.remaining).toBeNull()
  })

  it('nada tocando: null; espera vira wait', () => {
    expect(buildRemoteState(input(), 0).playing).toBeNull()
    expect(buildRemoteState(input({ waitUntil: 123 }), 0).wait).toEqual({ until: 123 })
    expect(buildRemoteState(input(), 0).wait).toBeNull()
  })
})
