import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { activateAudio } from '../src/services/session'
import { FakeAnalyser, FakeGain, FakeNode, FakeSource, FakeStream, flush } from './fakeInputAudio'

// Ativação com o motor inteiro (Web Audio de mentira): no app de Windows, sem os nomes das saídas,
// a ativação pede a permissão de microfone antes de ligar o motor, para o "Padrão do sistema" fixar
// o aparelho real.

class FakeBiquad extends FakeGain {
  readonly frequency = this.gain
  readonly Q = this.gain
}

const order: string[] = []
const sinks: string[] = []

class FakeContext extends EventTarget {
  currentTime = 10
  state = 'running'
  sampleRate = 48000
  baseLatency = 0
  outputLatency = 0
  readonly destination = new FakeNode()
  constructor() {
    super()
    order.push('motor')
  }
  resume(): Promise<void> {
    return Promise.resolve()
  }
  close(): Promise<void> {
    this.state = 'closed'
    return Promise.resolve()
  }
  setSinkId(id: string): Promise<void> {
    sinks.push(id)
    return Promise.resolve()
  }
}

/** Saídas como o Chromium lista: sem a permissão de microfone, sem nomes nem ids. */
const saidas = (comNomes: boolean) =>
  comNomes
    ? [
        { kind: 'audiooutput', deviceId: 'default', label: 'Padrão - Alto-falantes (Realtek)', groupId: 'g1' },
        { kind: 'audiooutput', deviceId: 'spk', label: 'Alto-falantes (Realtek)', groupId: 'g1' },
        { kind: 'audiooutput', deviceId: 'usb', label: 'Fone USB', groupId: 'g2' },
      ]
    : [{ kind: 'audiooutput', deviceId: '', label: '', groupId: '' }]

let permitido = false
const permissoes: FakeStream[] = []
const getUserMedia = vi.fn(async () => {
  order.push('permissão')
  permitido = true
  const stream = new FakeStream()
  permissoes.push(stream)
  return stream as unknown as MediaStream
})

/** No app de Windows existe `window.chrome.webview`; no navegador, não. */
const appDeWindows = () =>
  vi.stubGlobal('window', { chrome: { webview: { postMessage: () => undefined, addEventListener: () => undefined } } })

beforeEach(() => {
  order.length = 0
  sinks.length = 0
  permissoes.length = 0
  permitido = false
  getUserMedia.mockClear()
  vi.stubGlobal('window', {}) // navegador: sem `chrome.webview`
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeBiquad)
  vi.stubGlobal('DynamicsCompressorNode', FakeNode)
  vi.stubGlobal('WaveShaperNode', FakeNode)
  vi.stubGlobal('ChannelSplitterNode', FakeNode)
  vi.stubGlobal('AnalyserNode', FakeAnalyser)
  vi.stubGlobal('MediaStreamAudioSourceNode', FakeSource)
  vi.stubGlobal('navigator', {
    mediaDevices: {
      enumerateDevices: async () => saidas(permitido),
      getUserMedia,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.useRealTimers()
  AudioEngine.disposeInstance()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('activateAudio: "Padrão do sistema" fixado no app de Windows', () => {
  it('nomes ocultos no app: pede a permissão antes de ligar o motor, fecha o microfone e fixa o aparelho real', async () => {
    appDeWindows()
    await activateAudio()
    await flush()
    expect(order).toEqual(['permissão', 'motor'])
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(permissoes[0].tracks[0].stopped).toBe(true)
    expect(sinks).toEqual(['spk'])
    expect(AudioEngine.get().outputs.snapshot).toMatchObject({ deviceId: '', activeDeviceId: 'spk' })
  })

  it('nomes já visíveis no app: não pede nada', async () => {
    appDeWindows()
    permitido = true
    await activateAudio()
    await flush()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(AudioEngine.get().outputs.snapshot.activeDeviceId).toBe('spk')
  })

  it('no navegador: não pede (a ativação segue como antes)', async () => {
    await activateAudio()
    await flush()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(AudioEngine.get().isReady).toBe(true)
    expect(AudioEngine.get().outputs.snapshot.activeDeviceId).toBe('')
  })

  it('a permissão demora mais de 1,5 s: a ativação segue, e a trilha que chega depois para na hora', async () => {
    appDeWindows()
    vi.useFakeTimers()
    let entregar: (stream: FakeStream) => void = () => undefined
    getUserMedia.mockImplementationOnce(
      () => new Promise<MediaStream>((resolve) => (entregar = (s) => resolve(s as unknown as MediaStream))),
    )
    const ativando = activateAudio()
    await vi.advanceTimersByTimeAsync(1499)
    expect(order).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await ativando
    expect(order).toEqual(['motor'])
    expect(AudioEngine.get().isReady).toBe(true)
    const tarde = new FakeStream()
    entregar(tarde)
    await vi.advanceTimersByTimeAsync(0)
    expect(tarde.tracks[0].stopped).toBe(true)
  })
})
