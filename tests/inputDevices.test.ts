import { describe, expect, it } from 'vitest'
import {
  describeInputError,
  diffInputDevices,
  inputConstraints,
  listInputDevices,
  matchChannelDevice,
  sanitizeInputChannels,
} from '../src/audio/inputDevices'
import type { InputChannelConfig, InputDevice } from '../src/audio/types'

const dev = (deviceId: string, label: string, groupId = ''): InputDevice => ({ deviceId, label, groupId })
const cfg = (over: Partial<InputChannelConfig> = {}): InputChannelConfig => ({
  id: 'c1', deviceId: 'a', groupId: '', deviceLabel: 'Mic USB', channel: 0, name: 'Voz', volume: 1, ...over,
})
const info = (kind: string, deviceId: string, label: string) => ({ kind, deviceId, label, groupId: 'g' }) as MediaDeviceInfo

describe('listInputDevices', () => {
  it('ignora saídas e apelidos e diz se há nomes', async () => {
    const list = [
      info('audioinput', 'default', 'Padrão - Mic'),
      info('audioinput', 'communications', 'Comunicação - Mic'),
      info('audioinput', 'a', 'Mic USB'),
      info('audioinput', 'b', 'Linha'),
      info('audiooutput', 'o', 'Caixa'),
    ]
    const r = await listInputDevices({ enumerateDevices: async () => list })
    expect(r.devices.map((d) => d.deviceId)).toEqual(['a', 'b'])
    expect(r.labelsAvailable).toBe(true)
    const semNomes = await listInputDevices({ enumerateDevices: async () => [info('audioinput', 'a', '')] })
    expect(semNomes.labelsAvailable).toBe(false)
    expect(semNomes.devices[0].label).toBe('Entrada 1')
  })
})

describe('matchChannelDevice', () => {
  it('acha pelo id', () => {
    expect(matchChannelDevice(cfg(), [dev('a', 'Mic USB')], new Set())).toEqual({ deviceId: 'a', by: 'id' })
  })
  it('acha pelo nome quando o id sumiu e só um aparelho tem o nome', () => {
    expect(matchChannelDevice(cfg(), [dev('b2', 'Mic USB'), dev('x', 'Outro')], new Set())).toEqual({ deviceId: 'b2', by: 'name' })
  })
  it('com dois aparelhos do mesmo nome e nenhum id batendo devolve null', () => {
    expect(matchChannelDevice(cfg(), [dev('b1', 'Mic USB'), dev('b2', 'Mic USB')], new Set())).toBeNull()
  })
  it('não usa aparelho já tomado por outro canal (claimed)', () => {
    expect(matchChannelDevice(cfg(), [dev('a', 'Mic USB')], new Set(['a']))).toBeNull()
    expect(matchChannelDevice(cfg({ deviceId: 'zz' }), [dev('b2', 'Mic USB')], new Set(['b2']))).toBeNull()
  })
})

describe('diffInputDevices', () => {
  it('separa ligados e desligados', () => {
    const r = diffInputDevices([dev('a', 'A'), dev('b', 'B')], [dev('b', 'B'), dev('c', 'C')])
    expect(r.added.map((d) => d.deviceId)).toEqual(['c'])
    expect(r.removed.map((d) => d.deviceId)).toEqual(['a'])
  })
})

describe('sanitizeInputChannels', () => {
  it('não array vira lista vazia', () => {
    expect(sanitizeInputChannels('x')).toEqual([])
    expect(sanitizeInputChannels(null)).toEqual([])
  })
  it('limpa lixo e limita valores', () => {
    const raw = [
      null,
      { deviceId: 'sem id' },
      { id: 'a', channel: 2, volume: 9, name: `  ${'x'.repeat(60)}  ` },
      { id: 'a', name: 'repetido' },
      { id: 'b', name: '   ', volume: -3 },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `n${i}` })),
    ]
    const r = sanitizeInputChannels(raw)
    expect(r).toHaveLength(8)
    expect(r[0]).toMatchObject({ id: 'a', channel: 0, volume: 1.5 })
    expect(r[0].name).toBe('x'.repeat(40))
    expect(r[1]).toMatchObject({ id: 'b', name: 'Entrada 2', volume: 0 })
    expect(new Set(r.map((c) => c.id)).size).toBe(r.length)
    expect(r.every((c) => c.channel === 0 || c.channel === 1)).toBe(true)
  })
})

describe('describeInputError', () => {
  const named = (name: string) => Object.assign(new Error('x'), { name })
  it('traduz os erros do navegador', () => {
    expect(describeInputError(named('NotAllowedError'))).toBe('a permissão de microfone foi negada')
    expect(describeInputError(named('NotReadableError'))).toBe('o aparelho está em uso por outro programa')
    expect(describeInputError(named('NotFoundError'))).toBe('o aparelho não foi encontrado')
    expect(describeInputError(named('OverconstrainedError'))).toBe('o aparelho não foi encontrado')
    expect(describeInputError(new Error('?'))).toBe('não deu para abrir o aparelho')
    expect(describeInputError(undefined)).toBe('não deu para abrir o aparelho')
  })
})

describe('inputConstraints', () => {
  it('desliga eco, ruído e ganho automático e pede o id exato', () => {
    expect(inputConstraints('a')).toEqual({
      deviceId: { exact: 'a' }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    })
  })
})
