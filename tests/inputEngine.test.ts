import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { FakeAnalyser, FakeGain, FakeNode, FakeSource, FakeStream, cfg, dev, flush } from './fakeInputAudio'

// Motor inteiro com Web Audio de mentira: confere que a mesa de entradas liga na ativação
// e que PANIC e "Parar com fade" (fadeAll) não mexem nela.

class FakeBiquad extends FakeGain {
  readonly frequency = this.gain
  readonly Q = this.gain
}

class FakeContext extends EventTarget {
  currentTime = 10
  state = 'running'
  sampleRate = 48000
  baseLatency = 0
  outputLatency = 0
  readonly destination = new FakeNode()
  resume(): Promise<void> {
    return Promise.resolve()
  }
  close(): Promise<void> {
    this.state = 'closed'
    return Promise.resolve()
  }
}

const getUserMedia = vi.fn(async () => new FakeStream() as unknown as MediaStream)

beforeEach(() => {
  getUserMedia.mockClear()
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
      enumerateDevices: async () => [{ ...dev('mic'), kind: 'audioinput' }],
      getUserMedia,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  AudioEngine.disposeInstance()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Motor ativo com um canal de entrada ABERTO (não cortado). */
async function activeWithOpenChannel() {
  const engine = AudioEngine.get()
  engine.inputs.load([cfg('a', 'mic')])
  await engine.activate()
  await flush()
  engine.inputs.setCut('a', false)
  expect(engine.inputs.snapshot.channels[0].cut).toBe(false)
  return engine
}

describe('motor: mesa de entradas', () => {
  it('o snapshot do motor traz inputs (e nada abre antes da ativação)', async () => {
    const engine = AudioEngine.get()
    engine.inputs.load([cfg('a', 'mic')])
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(engine.getSnapshot().inputs.channels).toEqual([])
    await engine.activate()
    await flush()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    const snap = engine.getSnapshot()
    expect(snap.inputs.channels).toHaveLength(1)
    expect(snap.inputs.channels[0]).toMatchObject({ id: 'a', connection: 'ok', cut: true })
  })

  it('panic() não mexe no cortado das entradas', async () => {
    const engine = await activeWithOpenChannel()
    engine.panic()
    expect(engine.inputs.snapshot.channels[0].cut).toBe(false)
  })

  it('fadeAll() não mexe nas entradas', async () => {
    const engine = await activeWithOpenChannel()
    engine.fadeAll(1)
    expect(engine.inputs.snapshot.channels[0].cut).toBe(false)
  })

  it('placa de 2 canais desligada: o aviso que chega à tela traz os dois nomes', async () => {
    const engine = AudioEngine.get()
    engine.inputs.load([{ ...cfg('g', 'mic', 0), name: 'Guitarra' }, { ...cfg('v', 'mic', 1), name: 'Violão' }])
    await engine.activate()
    await flush()
    const shown: string[] = []
    engine.subscribe((s) => {
      if (s.lastNotice && s.lastNotice.message !== shown.at(-1)) shown.push(s.lastNotice.message)
    })
    const stream = (await getUserMedia.mock.results[0].value) as unknown as FakeStream
    stream.tracks[0].dispatchEvent(new Event('ended'))
    await flush()
    expect(shown).toEqual(['ENTRADA DESCONECTADA: Guitarra, Violão'])
  })

  it('aviso menos grave no mesmo turno não apaga um erro que a tela ainda não recebeu', async () => {
    const engine = AudioEngine.get()
    engine.notice('error', 'input', 'ENTRADA DESCONECTADA: Violão')
    engine.notice('info', 'input', 'Entrada disponível: Placa USB')
    engine.notice('warning', 'output', 'Saída de áudio reconectada')
    await flush()
    expect(engine.getSnapshot().lastNotice).toMatchObject({ level: 'error', message: 'ENTRADA DESCONECTADA: Violão' })
    // Já na tela: o próximo aviso, mesmo menos grave, entra normalmente.
    engine.notice('info', 'input', 'Entrada disponível: Placa USB')
    await flush()
    expect(engine.getSnapshot().lastNotice).toMatchObject({ level: 'info', message: 'Entrada disponível: Placa USB' })
    // Mesma gravidade no mesmo turno: vale o mais novo, como antes.
    engine.notice('warning', 'input', 'Entrada reconectada: Voz')
    engine.notice('warning', 'input', 'Entrada reconectada: Violão')
    await flush()
    expect(engine.getSnapshot().lastNotice?.message).toBe('Entrada reconectada: Violão')
  })

  it('os avisos da mesa saem como aviso do motor, no escopo input', async () => {
    const engine = AudioEngine.get()
    getUserMedia.mockRejectedValueOnce(new DOMException('negado', 'NotAllowedError'))
    engine.inputs.load([cfg('a', 'mic')])
    await engine.activate()
    await flush()
    expect(engine.getSnapshot().lastNotice?.scope).toBe('input')
  })
})

// O que o fone Bluetooth fez no ensaio: a trilha termina, o fone some da lista, volta, abrir demora, e o
// Windows dispara mais `devicechange` enquanto o fone troca de perfil. A tela tem de receber 'ok' no fim.
describe('motor: fone Bluetooth desligado e religado', () => {
  it('o snapshot publicado volta a ok, com os canais do aparelho', async () => {
    let present = true
    const media = new EventTarget()
    const mono = () => {
      const s = new FakeStream()
      Object.assign(s.tracks[0], { getSettings: () => ({ channelCount: 1 }) })
      return s as unknown as MediaStream
    }
    const pending: ((s: MediaStream) => void)[] = []
    const gum = vi.fn(
      (): Promise<MediaStream> =>
        gum.mock.calls.length === 1 ? Promise.resolve(mono()) : new Promise((resolve) => pending.push(resolve)),
    )
    vi.stubGlobal('navigator', {
      mediaDevices: Object.assign(media, {
        enumerateDevices: async () => [
          { ...dev('mic', 'Notebook'), kind: 'audioinput' },
          ...(present ? [{ ...dev('bt', 'Headset JBL'), kind: 'audioinput' }] : []),
        ],
        getUserMedia: gum,
      }),
    })
    const engine = AudioEngine.get()
    engine.inputs.load([{ ...cfg('a', 'bt'), name: 'Entrada 1' }])
    await engine.activate()
    await flush()
    const published = () => engine.getSnapshot().inputs.channels[0]
    expect(published()).toMatchObject({ connection: 'ok', deviceChannels: 1 })
    const first = (await gum.mock.results[0].value) as unknown as FakeStream

    present = false
    first.tracks[0].dispatchEvent(new Event('ended'))
    media.dispatchEvent(new Event('devicechange'))
    await flush()
    expect(published()).toMatchObject({ connection: 'desconectado' })

    present = true
    media.dispatchEvent(new Event('devicechange'))
    await flush()
    media.dispatchEvent(new Event('devicechange'))
    await flush()
    expect(pending).toHaveLength(1)
    pending[0](mono())
    await flush()
    media.dispatchEvent(new Event('devicechange'))
    await flush()

    expect(engine.inputs.snapshot.channels[0]).toMatchObject({ connection: 'ok', deviceChannels: 1 })
    expect(published()).toMatchObject({ connection: 'ok', deviceChannels: 1 })
    expect(engine.getSnapshot().lastNotice?.message).toBe('Entrada reconectada: Entrada 1')
  })
})
