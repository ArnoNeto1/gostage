import { describe, expect, it } from 'vitest'
import type { InputChannelState, InputDevice } from '../src/audio/types'
import { deviceListNote, deviceOptions, pickDevice } from '../src/components/inputs/deviceChoice'
import { cfg, dev } from './fakeInputAudio'

const canal = (deviceId: string, deviceLabel: string): InputChannelState => ({
  ...cfg('a', deviceId),
  deviceLabel,
  connection: 'desconectado',
  cut: true,
  error: null,
  deviceChannels: null,
})

describe('Trocar aparelho: o aparelho sumido não é escolha', () => {
  it('o aparelho do canal sumiu: aparece "(desconectado)" e desabilitado; a escolha inicial é o primeiro presente', () => {
    const devices = [dev('mic', 'Microfone (Realtek)'), dev('usb2', 'Placa USB')]
    const channel = canal('usb', 'Microfone USB')
    expect(deviceOptions(devices, channel)).toEqual([
      { deviceId: 'usb', text: 'Microfone USB (desconectado)', disabled: true },
      { deviceId: 'mic', text: 'Microfone (Realtek)', disabled: false },
      { deviceId: 'usb2', text: 'Placa USB', disabled: false },
    ])
    expect(pickDevice(devices, channel.deviceId)).toBe('mic')
  })

  it('confirmar nunca abre um id ausente: escolha fora da lista vira o primeiro presente; sem nenhum, nada', () => {
    expect(pickDevice([dev('mic')], 'sumiu')).toBe('mic')
    expect(pickDevice([], 'sumiu')).toBe('')
  })

  it('o aparelho do canal está presente (canal com erro): continua escolhido, nada desabilitado', () => {
    expect(pickDevice([dev('mic'), dev('usb')], 'usb')).toBe('usb')
    expect(deviceOptions([dev('mic'), dev('usb')], canal('usb', 'usb')).map((o) => o.disabled)).toEqual([false, false])
  })

  it('nova entrada: só os presentes; nome provisório marcado; sumido sem nome guardado', () => {
    const provisorio: InputDevice = { deviceId: 'x', label: 'Entrada 1', groupId: '', named: false }
    expect(deviceOptions([provisorio], null)).toEqual([{ deviceId: 'x', text: 'Entrada 1 (nome provisório)', disabled: false }])
    expect(pickDevice([provisorio], '')).toBe('x')
    expect(deviceOptions([], canal('usb', ''))).toEqual([{ deviceId: 'usb', text: 'Aparelho anterior (desconectado)', disabled: true }])
  })
})

describe('Nova entrada: o que a janela mostra no lugar da lista de aparelhos', () => {
  const base = { present: 0, labelsAvailable: false, revealing: false, permission: null } as const

  it('procurando enquanto pede a permissão de microfone', () => {
    expect(deviceListNote({ ...base, revealing: true })).toBe('searching')
    expect(deviceListNote({ ...base, revealing: true, present: 2 })).toBe('searching')
  })

  it('permissão negada e lista vazia: diz isso, não "nenhum aparelho"', () => {
    expect(deviceListNote({ ...base, permission: 'denied' })).toBe('denied')
  })

  it('"nenhum aparelho" só com a lista vazia de verdade: com a permissão, ou sem aparelho de entrada', () => {
    expect(deviceListNote({ ...base, labelsAvailable: true, permission: 'granted' })).toBe('empty')
    expect(deviceListNote({ ...base, permission: 'missing' })).toBe('empty')
  })

  it('com aparelhos, a lista', () => {
    expect(deviceListNote({ ...base, present: 1, permission: 'denied' })).toBeNull()
    expect(deviceListNote({ ...base, present: 3, labelsAvailable: true })).toBeNull()
  })
})
