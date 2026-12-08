import { describe, expect, it } from 'vitest'
import { remoteButtonLabel, remoteError, remoteHint, remoteOtherUrls, REMOTE_FIREWALL_HINT } from '../src/app/remoteText'
import { INITIAL_REMOTE_STATUS, type RemoteStatus } from '../src/store/remoteStore'

const status = (patch: Partial<RemoteStatus>): RemoteStatus => ({ ...INITIAL_REMOTE_STATUS, ...patch })

describe('remoteButtonLabel', () => {
  it('desligado', () => expect(remoteButtonLabel(status({ enabled: false }))).toBe('Celular'))
  it('ligado sem clientes', () => expect(remoteButtonLabel(status({ enabled: true, clients: 0 }))).toBe('Celular ligado'))
  it('ligado com clientes', () => {
    expect(remoteButtonLabel(status({ enabled: true, clients: 1 }))).toBe('Celular · 1')
    expect(remoteButtonLabel(status({ enabled: true, clients: 2 }))).toBe('Celular · 2')
  })
})

describe('remoteHint', () => {
  it('aparece ligado e sem nunca ter conectado', () => {
    expect(remoteHint(status({ enabled: true, everConnected: false }))).toBe(REMOTE_FIREWALL_HINT)
  })
  it('some depois de conectar ou desligado', () => {
    expect(remoteHint(status({ enabled: true, everConnected: true }))).toBeNull()
    expect(remoteHint(status({ enabled: false }))).toBeNull()
  })
  it('texto combinado', () => {
    expect(REMOTE_FIREWALL_HINT).toBe(
      "Se o celular não abrir, confira se estão na mesma rede e se o Windows liberou o GoStage. Em rede marcada como Pública, marque também 'Redes públicas'.",
    )
  })
})

describe('remoteError', () => {
  it('devolve o erro do status', () => {
    expect(remoteError(status({ error: 'porta ocupada' }))).toBe('porta ocupada')
    expect(remoteError(status({}))).toBeNull()
  })
})

describe('remoteOtherUrls', () => {
  it('os outros links vêm completos, com o código', () => {
    const urls = ['http://192.168.0.2:8765/?k=abc', 'http://10.0.0.5:8765/?k=abc']
    expect(remoteOtherUrls(status({ enabled: true, url: urls[0], urls }))).toEqual(['http://10.0.0.5:8765/?k=abc'])
  })
  it('um endereço só, ou desligado: lista vazia', () => {
    expect(remoteOtherUrls(status({ enabled: true, url: 'http://a:1/?k=x', urls: ['http://a:1/?k=x'] }))).toEqual([])
    expect(remoteOtherUrls(status({ enabled: false, urls: ['http://a:1/?k=x', 'http://b:1/?k=x'] }))).toEqual([])
  })
})
