import { afterEach, describe, expect, it, vi } from 'vitest'
import { installDesktopBridge } from '../src/app/desktopBridge'
import { installUnloadGuard } from '../src/app/unloadGuard'
import { AudioEngine } from '../src/audio/AudioEngine'
import { isSoundLive } from '../src/audio/liveSound'
import type { InputChannelState, InputConnection } from '../src/audio/types'
import { useUiStore } from '../src/store/uiStore'
import { cfg } from './fakeInputAudio'

const canal = (connection: InputConnection, cut: boolean): InputChannelState => ({
  ...cfg('a', 'mic'),
  connection,
  cut,
  error: null,
  deviceChannels: null,
})

const motor = (active: number, channels: InputChannelState[] = []) => ({
  getActiveCount: () => active,
  inputs: { snapshot: { channels, devices: [], labelsAvailable: true } },
})

describe('isSoundLive: som ao vivo para os avisos de saída e as tarefas que esperam o silêncio', () => {
  it('faixa, efeito ou prévia tocando conta', () => {
    expect(isSoundLive(motor(0))).toBe(false)
    expect(isSoundLive(motor(2))).toBe(true)
  })

  it('entrada ligada e sem o Cortar conta, mesmo com nada tocando', () => {
    expect(isSoundLive(motor(0, [canal('ok', false)]))).toBe(true)
  })

  it('entrada cortada, desconectada, com erro ou ainda abrindo não conta', () => {
    expect(isSoundLive(motor(0, [canal('ok', true)]))).toBe(false)
    expect(isSoundLive(motor(0, [canal('desconectado', false), canal('erro', false), canal('aguardando', false)]))).toBe(false)
  })
})

describe('avisos de saída com um microfone aberto e nada tocando', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** Motor real sem nada tocando; a mesa diz se o microfone está aberto. */
  function microfone(aberto: boolean) {
    const engine = AudioEngine.get()
    vi.spyOn(engine, 'getActiveCount').mockReturnValue(0)
    const mesa = vi.spyOn(engine.inputs, 'snapshot', 'get')
    const abrir = (sim: boolean) => mesa.mockReturnValue({ channels: [canal('ok', !sim)], devices: [], labelsAvailable: true })
    abrir(aberto)
    useUiStore.setState({ mode: 'edit' })
    return abrir
  }

  it('fechar ou recarregar a aba pede confirmação; com o microfone cortado, não', () => {
    let onBeforeUnload: (event: { preventDefault(): void; returnValue: unknown }) => void = () => undefined
    vi.stubGlobal('window', {
      addEventListener: (_type: string, fn: typeof onBeforeUnload) => (onBeforeUnload = fn),
      removeEventListener: () => undefined,
    })
    const abrir = microfone(true)
    const off = installUnloadGuard()
    const aberto = { preventDefault: vi.fn(), returnValue: undefined as unknown }
    onBeforeUnload(aberto)
    expect(aberto.preventDefault).toHaveBeenCalled()
    abrir(false)
    const cortado = { preventDefault: vi.fn(), returnValue: undefined as unknown }
    onBeforeUnload(cortado)
    expect(cortado.preventDefault).not.toHaveBeenCalled()
    off()
  })

  it('app de Windows: ao fechar a janela, a página responde que há som', async () => {
    let onMessage: (event: { data: unknown }) => void = () => undefined
    const postMessage = vi.fn()
    vi.stubGlobal('window', {
      chrome: { webview: { postMessage, addEventListener: (_type: string, fn: typeof onMessage) => (onMessage = fn) } },
    })
    microfone(true)
    installDesktopBridge()
    onMessage({ data: 'stagecue:closing' })
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled())
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'stagecue:close-state', playing: true }))
  })
})
