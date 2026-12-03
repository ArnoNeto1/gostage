import { describe, expect, it } from 'vitest'
import { matchAllChannels, planDeviceChange, type ReconnectChannel } from '../src/audio/inputReconnect'
import type { InputDevice } from '../src/audio/types'

const dev = (deviceId: string, label = deviceId): InputDevice => ({ deviceId, label, groupId: `g-${deviceId}`, named: true })
const ch = (id: string, deviceId: string, connection: ReconnectChannel['connection'] = 'ok', channel: 0 | 1 = 0): ReconnectChannel => ({
  id,
  deviceId,
  groupId: '',
  deviceLabel: deviceId,
  channel,
  name: id,
  volume: 1,
  connection,
})

describe('planDeviceChange', () => {
  it('canal aberto cujo aparelho sumiu: missing; canal que já estava desconectado: nada', () => {
    const r = planDeviceChange([ch('a', 'mic'), ch('b', 'usb', 'desconectado')], [dev('mic'), dev('usb')], [])
    expect(r.actions).toEqual([{ kind: 'missing', id: 'a' }])
  })

  it('o mesmo id voltou: reopen só para canal desconectado', () => {
    const r = planDeviceChange([ch('a', 'mic', 'desconectado'), ch('b', 'usb')], [dev('usb')], [dev('mic'), dev('usb')])
    expect(r.actions).toEqual([{ kind: 'reopen', id: 'a' }])
    expect(r.available).toEqual([])
  })

  it('voltou só pelo nome: rebind com o id e o grupo novos; o aparelho novo não vira "disponível"', () => {
    const novo: InputDevice = { deviceId: 'mic2', label: 'mic', groupId: 'g-novo', named: true }
    const r = planDeviceChange([ch('a', 'mic', 'desconectado')], [], [novo])
    expect(r.actions).toEqual([{ kind: 'rebind', id: 'a', deviceId: 'mic2', groupId: 'g-novo' }])
    expect(r.available).toEqual([])
  })

  it('dois aparelhos com o nome e nenhum id: nada muda', () => {
    const r = planDeviceChange([ch('a', 'mic', 'desconectado')], [], [dev('x', 'mic'), dev('y', 'mic')])
    expect(r.actions).toEqual([])
    expect(r.available.map((d) => d.deviceId)).toEqual(['x', 'y'])
  })

  it('aparelho novo que nenhum canal usa fica em available', () => {
    const r = planDeviceChange([ch('a', 'mic')], [dev('mic')], [dev('mic'), dev('usb')])
    expect(r.actions).toEqual([])
    expect(r.available.map((d) => d.deviceId)).toEqual(['usb'])
  })
})

describe('matchAllChannels', () => {
  it('canal 0 e 1 do mesmo aparelho acham o mesmo id; um aparelho de outro canal não é levado pelo nome', () => {
    const m = matchAllChannels([ch('l', 'usb', 'ok', 0), ch('r', 'usb', 'ok', 1), ch('m', 'mic')], [dev('usb'), dev('mic')])
    expect(m.get('l')).toEqual({ deviceId: 'usb', by: 'id' })
    expect(m.get('r')).toEqual({ deviceId: 'usb', by: 'id' })
    const roubo = matchAllChannels([{ ...ch('a', 'velho'), deviceLabel: 'mic' }, ch('m', 'mic2')], [{ ...dev('mic2', 'mic') }])
    expect(roubo.get('a')).toBeUndefined()
  })
})
