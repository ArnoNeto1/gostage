import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InputMixer, type InputMixerHooks } from '../src/audio/InputMixer'
import { CUT_RAMP, FADER_RAMP, INPUT_MAX_CHANNELS } from '../src/audio/constants'
import type { InputChannelConfig, InputDevice } from '../src/audio/types'

// Web Audio de mentira (os testes rodam no Node): conexões, rampas e streams com trilhas.

class FakeParam {
  value: number
  cancels: number[] = []
  /** Último alvo de rampa e a duração (fim - início). */
  rampTarget: number | null = null
  rampEnd: number | null = null
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(t: number): void {
    this.cancels.push(t)
  }
  setValueAtTime(): void {}
  linearRampToValueAtTime(v: number, end: number): void {
    this.rampTarget = v
    this.rampEnd = end
  }
}

class FakeNode {
  readonly connections: { target: unknown; output?: number }[] = []
  disconnected = false
  connect(target: unknown, output?: number): void {
    this.connections.push({ target, output })
  }
  disconnect(): void {
    this.disconnected = true
  }
  feeds(target: unknown): boolean {
    return this.connections.some((c) => c.target === target)
  }
}

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
  }
}

class FakeAnalyser extends FakeNode {
  fftSize: number
  /** O que o analisador "ouve" (para checar o que o medidor lê). */
  samples = 0
  constructor(_ctx: unknown, options: { fftSize?: number } = {}) {
    super()
    this.fftSize = options.fftSize ?? 2048
  }
  getFloatTimeDomainData(buf: Float32Array): void {
    buf.fill(this.samples)
  }
}

class FakeSource extends FakeNode {
  readonly stream: FakeStream
  constructor(_ctx: unknown, options: { mediaStream: FakeStream }) {
    super()
    this.stream = options.mediaStream
  }
}

class FakeTrack extends EventTarget {
  stopped = false
  stop(): void {
    this.stopped = true
  }
}

class FakeStream {
  readonly tracks = [new FakeTrack()]
  getTracks(): FakeTrack[] {
    return this.tracks
  }
}

beforeEach(() => {
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('AnalyserNode', FakeAnalyser)
  vi.stubGlobal('ChannelSplitterNode', FakeNode)
  vi.stubGlobal('MediaStreamAudioSourceNode', FakeSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const dev = (deviceId: string, label = deviceId): InputDevice => ({ deviceId, label, groupId: `g-${deviceId}`, named: true })
const flush = () => new Promise<void>((r) => setTimeout(r, 0))

function setup(devices: InputDevice[] = [dev('mic'), dev('usb')], labelsAvailable = true) {
  const streams = new Map<string, FakeStream[]>()
  const openStream = vi.fn(async (deviceId: string) => {
    const s = new FakeStream()
    streams.set(deviceId, [...(streams.get(deviceId) ?? []), s])
    return s as unknown as MediaStream
  })
  const hooks = {
    notice: vi.fn(),
    onChange: vi.fn(),
    openStream,
    listDevices: vi.fn(async () => ({ devices, labelsAvailable })),
  } satisfies InputMixerHooks
  const mixer = new InputMixer(hooks)
  const ctx = { currentTime: 1 } as unknown as AudioContext
  const bus = new FakeNode()
  return { mixer, hooks, openStream, streams, ctx, bus, attach: () => mixer.attach(ctx, bus as unknown as AudioNode) }
}

const cfg = (id: string, deviceId: string, channel: 0 | 1 = 0, volume = 1): InputChannelConfig => ({
  id,
  deviceId,
  groupId: '',
  deviceLabel: deviceId,
  channel,
  name: id,
  volume,
})

describe('InputMixer: abertura', () => {
  it('antes de attach não chama openStream; load e addChannel só guardam a configuração', async () => {
    const { mixer, openStream } = setup()
    mixer.load([cfg('a', 'mic')])
    const id = mixer.addChannel({ deviceId: 'usb', channel: 0, name: 'Violão' })
    await flush()
    expect(id).not.toBeNull()
    expect(openStream).not.toHaveBeenCalled()
    expect(mixer.snapshot.channels.map((c) => [c.id, c.connection])).toEqual([
      ['a', 'aguardando'],
      [id, 'aguardando'],
    ])
  })

  it('attach abre um stream por aparelho, com inputConstraints, e todos os canais começam cortados', async () => {
    const { mixer, openStream, attach, bus } = setup()
    mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    // Mesmo que estivessem abertos antes: a ativação corta tudo.
    mixer.setCut('a', false)
    await attach()
    expect(openStream).toHaveBeenCalledTimes(2)
    expect(openStream.mock.calls.map((c) => c[0]).sort()).toEqual(['mic', 'usb'])
    expect(mixer.snapshot.channels.every((c) => c.cut && c.connection === 'ok')).toBe(true)
    const nodes = (mixer as unknown as { nodes: Map<string, { cut: FakeGain }> }).nodes
    expect(nodes.size).toBe(2)
    for (const { cut } of nodes.values()) {
      expect(cut.gain.value).toBe(0)
      expect(cut.feeds(bus)).toBe(true)
    }
  })

  it('dois canais do mesmo aparelho dividem um stream; remover os dois encerra as trilhas', async () => {
    const { mixer, openStream, streams, attach } = setup()
    mixer.load([cfg('l', 'usb', 0), cfg('r', 'usb', 1)])
    await attach()
    expect(openStream).toHaveBeenCalledTimes(1)
    const track = streams.get('usb')![0].tracks[0]
    mixer.removeChannel('l')
    expect(track.stopped).toBe(false)
    mixer.removeChannel('r')
    expect(track.stopped).toBe(true)
  })

  it('o canal certo do splitter alimenta cada canal', async () => {
    const { mixer, attach } = setup()
    mixer.load([cfg('l', 'usb', 0), cfg('r', 'usb', 1)])
    await attach()
    // saídas do splitter: [analyser l, volume l, analyser r, volume r]
    const splitter = (mixer as unknown as { taps: Map<string, { splitter: FakeNode }> }).taps.get('usb')!.splitter
    expect(splitter.connections.map((c) => c.output)).toEqual([0, 0, 1, 1])
  })

  it('getUserMedia recusado vira erro no canal e aviso, sem escapar; os outros canais seguem', async () => {
    const { mixer, hooks, attach } = setup()
    hooks.openStream.mockImplementation(async (id: string) => {
      if (id === 'mic') throw Object.assign(new Error('x'), { name: 'NotAllowedError' })
      return new FakeStream() as unknown as MediaStream
    })
    mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await expect(attach()).resolves.toBeUndefined()
    const [a, b] = mixer.snapshot.channels
    expect(a.connection).toBe('erro')
    expect(a.error).toBe('a permissão de microfone foi negada')
    expect(b.connection).toBe('ok')
    expect(hooks.notice).toHaveBeenCalledWith('error', '"a": a permissão de microfone foi negada')
  })

  it('canal novo nasce com volume 1 e cortado; o 9º canal devolve null', () => {
    const { mixer } = setup()
    for (let i = 0; i < INPUT_MAX_CHANNELS; i++) expect(mixer.addChannel({ deviceId: 'mic', channel: 0, name: `C${i}` })).not.toBeNull()
    expect(mixer.addChannel({ deviceId: 'mic', channel: 0, name: 'extra' })).toBeNull()
    expect(mixer.snapshot.channels).toHaveLength(INPUT_MAX_CHANNELS)
    expect(mixer.snapshot.channels.every((c) => c.volume === 1 && c.cut)).toBe(true)
  })

  it('só guarda o nome do aparelho se ele for de verdade (nome de reserva nunca vai para deviceLabel)', async () => {
    const reserva: InputDevice = { deviceId: 'x', label: 'Entrada 1', groupId: 'gx', named: false }
    const { mixer } = setup([reserva, dev('usb', 'Interface USB')])
    await mixer.refreshDevices()
    const a = mixer.addChannel({ deviceId: 'x', channel: 0, name: 'A' })
    const b = mixer.addChannel({ deviceId: 'usb', channel: 0, name: 'B' })
    const byId = (id: string | null) => mixer.snapshot.channels.find((c) => c.id === id)!
    expect(byId(a).deviceLabel).toBe('')
    expect(byId(b).deviceLabel).toBe('Interface USB')
    expect(byId(b).groupId).toBe('g-usb')
  })
})

describe('InputMixer: controles', () => {
  async function live() {
    const s = setup()
    s.mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await s.attach()
    const gains = (id: string) => {
      const n = (s.mixer as unknown as { nodes: Map<string, { volume: FakeGain; cut: FakeGain; analyser: FakeAnalyser }> }).nodes.get(id)!
      return n
    }
    return { ...s, gains }
  }

  it('setVolume limita a 0–1,5 e usa rampa FADER_RAMP; mudanças seguidas cancelam a rampa anterior', async () => {
    const { mixer, gains } = await live()
    const p = gains('a').volume.gain
    mixer.setVolume('a', 5)
    expect(p.rampTarget).toBe(1.5)
    expect(p.rampEnd).toBeCloseTo(1 + FADER_RAMP)
    mixer.setVolume('a', -2)
    expect(p.rampTarget).toBe(0)
    expect(p.cancels).toHaveLength(2)
    expect(mixer.snapshot.channels[0].volume).toBe(0)
  })

  it('setCut usa rampa CUT_RAMP; mudanças seguidas cancelam a rampa anterior', async () => {
    const { mixer, gains } = await live()
    const p = gains('a').cut.gain
    mixer.setCut('a', false)
    expect(p.rampTarget).toBe(1)
    expect(p.rampEnd).toBeCloseTo(1 + CUT_RAMP)
    mixer.setCut('a', true)
    expect(p.rampTarget).toBe(0)
    expect(p.cancels).toHaveLength(2)
    expect(p.value).toBe(0) // o valor nunca é atribuído direto: só a rampa mexe
  })

  it('cutAll corta todos e avisa a mudança uma vez', async () => {
    const { mixer, hooks, gains } = await live()
    mixer.setCut('a', false)
    mixer.setCut('b', false)
    await flush()
    hooks.onChange.mockClear()
    mixer.cutAll()
    await flush()
    expect(mixer.snapshot.channels.every((c) => c.cut)).toBe(true)
    expect(gains('a').cut.gain.rampTarget).toBe(0)
    expect(gains('b').cut.gain.rampTarget).toBe(0)
    expect(hooks.onChange).toHaveBeenCalledTimes(1)
  })

  it('várias mudanças no mesmo turno avisam onChange uma vez', async () => {
    const { mixer, hooks } = await live()
    await flush()
    hooks.onChange.mockClear()
    for (let i = 0; i < 20; i++) mixer.setVolume('a', i / 20)
    await flush()
    expect(hooks.onChange).toHaveBeenCalledTimes(1)
  })

  it('readMeter lê antes do volume e do Cortar', async () => {
    const { mixer, bus, gains } = await live()
    const n = gains('a')
    n.analyser.samples = 0.5
    const out = { rms: 0, peak: 0 }
    expect(mixer.readMeter('a', out)).toBe(true)
    expect(out.peak).toBeCloseTo(0.5)
    expect(out.rms).toBeCloseTo(0.5)
    // O analyser é alimentado pelo splitter, nunca pelo cutGain ou volumeGain.
    expect(n.cut.feeds(n.analyser)).toBe(false)
    expect(n.volume.feeds(n.analyser)).toBe(false)
    expect(n.volume.feeds(n.cut)).toBe(true)
    expect(n.cut.feeds(bus)).toBe(true)
    expect(mixer.readMeter('nao-existe', out)).toBe(false)
  })

  it('readMeter devolve falso antes do attach', () => {
    const { mixer } = setup()
    mixer.load([cfg('a', 'mic')])
    expect(mixer.readMeter('a', { rms: 0, peak: 0 })).toBe(false)
  })
})

describe('InputMixer: configuração', () => {
  it('onConfigChange recebe a configuração sem o estado cortado', () => {
    const { mixer } = setup()
    const listener = vi.fn()
    mixer.onConfigChange(listener)
    const id = mixer.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })!
    mixer.setVolume(id, 0.7)
    const last = listener.mock.calls.at(-1)![0] as Record<string, unknown>[]
    expect(listener).toHaveBeenCalledTimes(2)
    expect(last).toHaveLength(1)
    expect(last[0]).toMatchObject({ id, deviceId: 'mic', name: 'Voz', volume: 0.7, channel: 0 })
    expect(Object.keys(last[0])).not.toContain('cut')
    expect(Object.keys(last[0])).not.toContain('connection')
    expect(Object.keys(last[0])).not.toContain('error')
  })

  it('setCut não mexe na configuração guardada', () => {
    const { mixer } = setup()
    const id = mixer.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })!
    const listener = vi.fn()
    mixer.onConfigChange(listener)
    mixer.setCut(id, false)
    expect(listener).not.toHaveBeenCalled()
  })

  it('renameChannel corta espaços e limita a 40 letras; nome vazio é ignorado', () => {
    const { mixer } = setup()
    const id = mixer.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })!
    mixer.renameChannel(id, '   Violão   ')
    expect(mixer.snapshot.channels[0].name).toBe('Violão')
    mixer.renameChannel(id, 'x'.repeat(60))
    expect(mixer.snapshot.channels[0].name).toBe('x'.repeat(40))
    mixer.renameChannel(id, '   ')
    expect(mixer.snapshot.channels[0].name).toBe('x'.repeat(40))
  })

  it('swapDevice mantém nome e volume, religa ao novo aparelho e volta cortado', async () => {
    const { mixer, streams, attach } = setup()
    mixer.load([cfg('a', 'mic', 0, 0.8)])
    await attach()
    mixer.setCut('a', false)
    mixer.swapDevice('a', 'usb', 1)
    await flush()
    const ch = mixer.snapshot.channels[0]
    expect(ch).toMatchObject({ deviceId: 'usb', channel: 1, name: 'a', volume: 0.8, cut: true, connection: 'ok', deviceLabel: 'usb' })
    expect(streams.get('mic')![0].tracks[0].stopped).toBe(true)
    expect(streams.get('usb')).toHaveLength(1)
  })

  it('detach fecha as trilhas e mantém a configuração', async () => {
    const { mixer, streams, attach } = setup()
    mixer.load([cfg('a', 'mic')])
    await attach()
    mixer.detach()
    expect(streams.get('mic')![0].tracks[0].stopped).toBe(true)
    expect(mixer.snapshot.channels).toHaveLength(1)
    expect(mixer.snapshot.channels[0].connection).toBe('aguardando')
  })

  it('refreshDevices põe a lista no snapshot', async () => {
    const { mixer } = setup([dev('mic'), dev('usb')], false)
    await mixer.refreshDevices()
    expect(mixer.snapshot.devices.map((d) => d.deviceId)).toEqual(['mic', 'usb'])
    expect(mixer.snapshot.labelsAvailable).toBe(false)
  })
})
