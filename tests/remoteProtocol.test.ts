import { describe, expect, it } from 'vitest'
import { parseRemoteCommand, stateChanged, type RemoteState } from '../src/remote/protocol'

// Protocolo do controle pelo celular: comandos aceitos e quando o estado mudou de verdade.

describe('parseRemoteCommand', () => {
  it('aceita um comando conhecido com id', () => {
    expect(parseRemoteCommand({ cmd: 'go', id: 'a1' })).toEqual({ cmd: 'go', id: 'a1' })
    for (const cmd of ['lowerRaise', 'duck', 'panic']) expect(parseRemoteCommand({ cmd, id: 'x' })?.cmd).toBe(cmd)
  })

  it('recusa cmd desconhecido', () => {
    expect(parseRemoteCommand({ cmd: 'apagar', id: 'a1' })).toBeNull()
    expect(parseRemoteCommand({ id: 'a1' })).toBeNull()
    expect(parseRemoteCommand({ cmd: 'toString', id: 'a1' })).toBeNull()
  })

  it('recusa id que não é texto ou passa de 64 caracteres', () => {
    expect(parseRemoteCommand({ cmd: 'go', id: 1 })).toBeNull()
    expect(parseRemoteCommand({ cmd: 'go' })).toBeNull()
    expect(parseRemoteCommand({ cmd: 'go', id: 'a'.repeat(65) })).toBeNull()
    expect(parseRemoteCommand({ cmd: 'go', id: 'a'.repeat(64) })).not.toBeNull()
  })

  it('recusa null, array, texto e __proto__', () => {
    expect(parseRemoteCommand(null)).toBeNull()
    expect(parseRemoteCommand(undefined)).toBeNull()
    expect(parseRemoteCommand('go')).toBeNull()
    expect(parseRemoteCommand([{ cmd: 'go', id: 'a' }])).toBeNull()
    expect(parseRemoteCommand(JSON.parse('{"__proto__":{"cmd":"go","id":"a"}}'))).toBeNull()
  })
})

const base: RemoteState = {
  v: 1,
  ready: true,
  go: { action: 'TOCAR', caption: 'Próxima: faixa 01 de 3', enabled: true },
  playing: { name: 'Abertura', number: '01', remaining: 10 },
  wait: null,
  lower: 'lower',
  lowerEnabled: true,
  mic: 'off',
  hostTime: 1000,
}
const withRemaining = (remaining: number | null): RemoteState => ({ ...base, playing: { name: 'Abertura', number: '01', remaining } })

describe('stateChanged', () => {
  it('sem estado anterior, mudou', () => {
    expect(stateChanged(null, base)).toBe(true)
  })

  it('só hostTime diferente: não mudou', () => {
    expect(stateChanged(base, { ...base, hostTime: 9999 })).toBe(false)
  })

  it('remaining 10,0 para 10,4: não mudou; para 8,9: mudou', () => {
    expect(stateChanged(withRemaining(10), withRemaining(10.4))).toBe(false)
    expect(stateChanged(withRemaining(10), withRemaining(8.9))).toBe(true)
  })

  it('remaining desconhecido (null) conta como mudança de e para um número', () => {
    expect(stateChanged(withRemaining(10), withRemaining(null))).toBe(true)
    expect(stateChanged(withRemaining(null), withRemaining(null))).toBe(false)
  })

  it('wait.until com jitter de poucos ms: não mudou; diferença grande: mudou', () => {
    const w = (until: number): RemoteState => ({ ...base, wait: { until } })
    expect(stateChanged(w(50000), w(50002))).toBe(false)
    expect(stateChanged(w(50000), w(50999))).toBe(false)
    expect(stateChanged(w(50000), w(51500))).toBe(true)
  })

  it('faixa, botão, microfone e espera diferentes: mudou', () => {
    expect(stateChanged(base, { ...base, playing: null })).toBe(true)
    expect(stateChanged(base, { ...base, go: { ...base.go, enabled: false } })).toBe(true)
    expect(stateChanged(base, { ...base, mic: 'on' })).toBe(true)
    expect(stateChanged(base, { ...base, lower: 'raise' })).toBe(true)
    expect(stateChanged(base, { ...base, wait: { until: 5 } })).toBe(true)
  })
})
