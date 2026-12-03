import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addInputChannel, cutAllInputs, removeInputChannel, renameInputChannel, setInputCut, setInputVolume, swapInputDevice } from '../src/app/inputActions'
import { AudioEngine } from '../src/audio/AudioEngine'
import { useUiStore } from '../src/store/uiStore'
import { cfg } from './fakeInputAudio'

const inputs = () => AudioEngine.get().inputs
const live = () => useUiStore.getState().setMode('live')
const edit = () => useUiStore.getState().setMode('edit')

beforeEach(() => {
  edit()
  inputs().onConfigChange(null)
  inputs().load([cfg('a', 'mic'), cfg('b', 'usb')])
})

afterEach(() => {
  vi.restoreAllMocks()
  edit()
})

const state = (id: string) => inputs().snapshot.channels.find((c) => c.id === id)

describe('modo edição', () => {
  it('adiciona, renomeia e remove', () => {
    const id = addInputChannel({ deviceId: 'mic', channel: 1, name: 'Violão' })
    expect(id).not.toBeNull()
    renameInputChannel(id!, 'Violão 2')
    expect(state(id!)?.name).toBe('Violão 2')
    removeInputChannel(id!)
    expect(state(id!)).toBeUndefined()
  })

  it('no limite de 8 dá o aviso exato', () => {
    const toast = vi.spyOn(useUiStore.getState(), 'pushToast')
    for (let i = 0; i < 6; i++) addInputChannel({ deviceId: 'mic', channel: 0, name: `x${i}` })
    expect(addInputChannel({ deviceId: 'mic', channel: 0, name: 'nono' })).toBeNull()
    expect(toast).toHaveBeenCalledWith('warning', 'No máximo 8 entradas.')
  })
})

describe('modo ao vivo', () => {
  it('adicionar, renomear e remover não fazem nada', () => {
    live()
    expect(addInputChannel({ deviceId: 'mic', channel: 0, name: 'x' })).toBeNull()
    renameInputChannel('a', 'Outro')
    removeInputChannel('a')
    expect(inputs().snapshot.channels.map((c) => c.name)).toEqual(['a', 'b'])
  })

  it('trocar aparelho só vale para canal desconectado ou com erro', () => {
    live()
    expect(swapInputDevice('a', 'usb', 0)).toBe(false) // aguardando
    const get = vi.spyOn(inputs(), 'snapshot', 'get')
    const swap = vi.spyOn(inputs(), 'swapDevice')
    for (const [connection, ok] of [['ok', false], ['desconectado', true], ['erro', true]] as const) {
      swap.mockClear()
      get.mockReturnValue({ channels: [{ ...state('a')!, connection }], devices: [], labelsAvailable: true })
      expect(swapInputDevice('a', 'usb', 1)).toBe(ok)
      expect(swap).toHaveBeenCalledTimes(ok ? 1 : 0)
    }
  })

  it('volume, Cortar e Cortar todas funcionam', () => {
    live()
    setInputVolume('a', 0.4)
    expect(state('a')?.volume).toBe(0.4)
    setInputCut('a', false)
    expect(state('a')?.cut).toBe(false)
    setInputCut('b', false)
    cutAllInputs()
    expect(inputs().snapshot.channels.every((c) => c.cut)).toBe(true)
  })

  it('no modo edição trocar aparelho vale sempre', () => {
    expect(swapInputDevice('a', 'usb', 1)).toBe(true)
    expect(state('a')?.deviceId).toBe('usb')
  })
})
