import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InputMixer, type InputMixerHooks } from '../src/audio/InputMixer'
import { inputConstraints } from '../src/audio/inputDevices'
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
  /** Como o Web Audio: desligar um alvo que não está ligado lança InvalidAccessError. */
  disconnect(target?: unknown): void {
    if (target === undefined) {
      this.connections.length = 0
      this.disconnected = true
      return
    }
    const i = this.connections.findIndex((c) => c.target === target)
    if (i < 0) throw new Error('InvalidAccessError')
    this.connections.splice(i, 1)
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
  vi.useRealTimers()
})

/** Passa o tempo da rampa do Cortar: só então nós e trilhas são soltos. */
const afterRamp = () => vi.advanceTimersByTime(CUT_RAMP * 1000 + 50)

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
    vi.useFakeTimers()
    expect(openStream).toHaveBeenCalledTimes(1)
    const track = streams.get('usb')![0].tracks[0]
    mixer.removeChannel('l')
    afterRamp()
    expect(track.stopped).toBe(false)
    mixer.removeChannel('r')
    afterRamp()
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
    vi.useFakeTimers()
    mixer.swapDevice('a', 'usb', 1)
    await vi.advanceTimersByTimeAsync(CUT_RAMP * 1000 + 50)
    const ch = mixer.snapshot.channels[0]
    expect(ch).toMatchObject({ deviceId: 'usb', channel: 1, name: 'a', volume: 0.8, cut: true, connection: 'ok', deviceLabel: 'usb' })
    expect(streams.get('mic')![0].tracks[0].stopped).toBe(true)
    expect(streams.get('usb')).toHaveLength(1)
  })

  it('detach fecha as trilhas e mantém a configuração', async () => {
    const { mixer, streams, attach } = setup()
    mixer.load([cfg('a', 'mic')])
    await attach()
    vi.useFakeTimers()
    mixer.detach()
    afterRamp()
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

describe('InputMixer: caminho padrão do navegador', () => {
  it('sem openStream, abre com getUserMedia({ audio: inputConstraints(id) })', async () => {
    const getUserMedia = vi.fn(async () => new FakeStream() as unknown as MediaStream)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() } })
    const mixer = new InputMixer({
      notice: vi.fn(),
      onChange: vi.fn(),
      listDevices: async () => ({ devices: [dev('mic')], labelsAvailable: true }),
    })
    mixer.load([cfg('a', 'mic')])
    await mixer.attach({ currentTime: 1 } as unknown as AudioContext, new FakeNode() as unknown as AudioNode)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: inputConstraints('mic') })
    expect(mixer.snapshot.channels[0].connection).toBe('ok')
  })
})

describe('InputMixer: corridas de abertura', () => {
  /** openStream que só resolve quando o teste manda. */
  function pendingSetup() {
    const s = setup()
    const resolvers: (() => void)[] = []
    const made: FakeStream[] = []
    s.hooks.openStream.mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          const st = new FakeStream()
          made.push(st)
          resolvers.push(() => resolve(st as unknown as MediaStream))
        }),
    )
    const tapCount = () => (s.mixer as unknown as { taps: Map<string, unknown> }).taps.size
    const nodeCount = () => (s.mixer as unknown as { nodes: Map<string, unknown> }).nodes.size
    return { ...s, resolvers, made, tapCount, nodeCount }
  }

  it('segundo attach no mesmo ctx com abertura pendente: um tap só, trilhas descartadas paradas, remover e detach não lançam', async () => {
    const { mixer, ctx, bus, resolvers, made, tapCount } = pendingSetup()
    mixer.load([cfg('a', 'mic')])
    const first = mixer.attach(ctx, bus as unknown as AudioNode)
    await flush()
    const second = mixer.attach(ctx, bus as unknown as AudioNode)
    await flush()
    expect(made).toHaveLength(2)
    resolvers[0]()
    await flush()
    resolvers[1]()
    await Promise.all([first, second])
    expect(tapCount()).toBe(1)
    expect(made[0].tracks[0].stopped).toBe(true) // a abertura velha foi descartada
    expect(made[1].tracks[0].stopped).toBe(false)
    vi.useFakeTimers()
    expect(() => mixer.removeChannel('a')).not.toThrow()
    afterRamp()
    expect(made[1].tracks[0].stopped).toBe(true)
    expect(() => mixer.detach()).not.toThrow()
  })

  it('detach durante a abertura: trilha parada e nada ligado', async () => {
    const { mixer, ctx, bus, resolvers, made, tapCount, nodeCount } = pendingSetup()
    mixer.load([cfg('a', 'mic')])
    const p = mixer.attach(ctx, bus as unknown as AudioNode)
    await flush()
    mixer.detach()
    resolvers[0]()
    await p
    expect(made[0].tracks[0].stopped).toBe(true)
    expect(tapCount()).toBe(0)
    expect(nodeCount()).toBe(0)
  })

  it('removeChannel durante a abertura: trilha parada e nada ligado', async () => {
    const { mixer, ctx, bus, resolvers, made, tapCount, nodeCount } = pendingSetup()
    mixer.load([cfg('a', 'mic')])
    const p = mixer.attach(ctx, bus as unknown as AudioNode)
    await flush()
    mixer.removeChannel('a')
    resolvers[0]()
    await p
    expect(made[0].tracks[0].stopped).toBe(true)
    expect(tapCount()).toBe(0)
    expect(nodeCount()).toBe(0)
  })

  it('addChannel do mesmo aparelho durante a abertura reaproveita a abertura pendente', async () => {
    const { mixer, ctx, bus, resolvers, made, tapCount } = pendingSetup()
    mixer.load([cfg('a', 'usb', 0)])
    const p = mixer.attach(ctx, bus as unknown as AudioNode)
    await flush()
    mixer.addChannel({ deviceId: 'usb', channel: 1, name: 'R' })
    expect(made).toHaveLength(1)
    resolvers[0]()
    await p
    await flush()
    expect(tapCount()).toBe(1)
    expect(mixer.snapshot.channels.every((c) => c.connection === 'ok')).toBe(true)
  })
})

describe('InputMixer: load com a mesa ligada', () => {
  async function live() {
    const s = setup()
    s.mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await s.attach()
    const nodes = () => (s.mixer as unknown as { nodes: Map<string, { volume: FakeGain; cut: FakeGain }> }).nodes
    return { ...s, nodes }
  }

  it('load troca os nós sem deixar órfãos; os antigos descem com rampa e cutAll corta o que soa', async () => {
    const { mixer, nodes, bus } = await live()
    mixer.setCut('a', false)
    const velho = nodes().get('a')!
    expect(velho.cut.gain.rampTarget).toBe(1)
    vi.useFakeTimers()
    mixer.load([cfg('a', 'mic'), cfg('c', 'usb')])
    expect(velho.cut.gain.rampTarget).toBe(0) // o nó antigo desceu com rampa
    expect(nodes().size).toBe(0)
    await vi.advanceTimersByTimeAsync(CUT_RAMP * 1000 + 50)
    expect(velho.cut.disconnected).toBe(true)
    expect(velho.cut.feeds(bus)).toBe(false)
    expect([...nodes().keys()].sort()).toEqual(['a', 'c'])
    for (const n of nodes().values()) expect(n.cut.gain.value).toBe(0) // religados cortados
    // Abre um canal e confere que cutAll alcança o nó, mesmo com o estado dizendo "cortado".
    mixer.setCut('c', false)
    const c = nodes().get('c')!
    ;(mixer as unknown as { channels: { id: string; cut: boolean }[] }).channels.find((x) => x.id === 'c')!.cut = true
    mixer.cutAll()
    expect(c.cut.gain.rampTarget).toBe(0)
    expect(mixer.snapshot.channels.every((x) => x.cut)).toBe(true)
  })
})

describe('InputMixer: sem estalo', () => {
  async function live() {
    const s = setup()
    s.mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await s.attach()
    const nodes = () => (s.mixer as unknown as { nodes: Map<string, { volume: FakeGain; cut: FakeGain }> }).nodes
    return { ...s, nodes }
  }

  it('o cutGain nasce em 0; canal aberto na hora de criar o nó sobe por rampa CUT_RAMP, não por salto', async () => {
    const s = setup()
    let abrir!: () => void
    s.hooks.openStream.mockImplementation(
      () => new Promise<MediaStream>((r) => (abrir = () => r(new FakeStream() as unknown as MediaStream))),
    )
    s.mixer.load([cfg('a', 'mic')])
    const p = s.attach()
    await flush()
    s.mixer.setCut('a', false) // abriu enquanto o aparelho ainda abria: ainda não há nó
    abrir()
    await p
    const n = (s.mixer as unknown as { nodes: Map<string, { cut: FakeGain }> }).nodes.get('a')!
    expect(n.cut.gain.value).toBe(0)
    expect(n.cut.gain.rampTarget).toBe(1)
    expect(n.cut.gain.rampEnd).toBeCloseTo(1 + CUT_RAMP)
  })

  it('removeChannel rampa o cutGain a 0 e só depois desliga os nós', async () => {
    const { mixer, nodes, bus } = await live()
    mixer.setCut('a', false)
    const n = nodes().get('a')!
    vi.useFakeTimers()
    mixer.removeChannel('a')
    expect(n.cut.gain.rampTarget).toBe(0)
    expect(n.cut.gain.rampEnd).toBeCloseTo(1 + CUT_RAMP)
    expect(n.cut.disconnected).toBe(false)
    expect(n.cut.feeds(bus)).toBe(true)
    afterRamp()
    expect(n.cut.disconnected).toBe(true)
  })

  it('swapDevice rampa o cutGain antigo a 0 e só depois desliga', async () => {
    const { mixer, nodes } = await live()
    mixer.setCut('a', false)
    const n = nodes().get('a')!
    vi.useFakeTimers()
    mixer.swapDevice('a', 'usb', 1)
    expect(n.cut.gain.rampTarget).toBe(0)
    expect(n.cut.disconnected).toBe(false)
    afterRamp()
    expect(n.cut.disconnected).toBe(true)
  })

  it('detach rampa o cutGain a 0 e só depois desliga e para as trilhas', async () => {
    const { mixer, nodes, streams } = await live()
    mixer.setCut('b', false)
    const n = nodes().get('b')!
    vi.useFakeTimers()
    mixer.detach()
    expect(n.cut.gain.rampTarget).toBe(0)
    expect(n.cut.disconnected).toBe(false)
    expect(streams.get('usb')![0].tracks[0].stopped).toBe(false)
    afterRamp()
    expect(n.cut.disconnected).toBe(true)
    expect(streams.get('usb')![0].tracks[0].stopped).toBe(true)
  })
})

describe('InputMixer: configuração guardada, campo a campo', () => {
  it('um campo de execução extra no estado não aparece no que onConfigChange recebe', () => {
    const { mixer } = setup()
    const id = mixer.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })!
    ;(mixer as unknown as { channels: Record<string, unknown>[] }).channels[0].deviceChannels = 2
    const listener = vi.fn()
    mixer.onConfigChange(listener)
    mixer.setVolume(id, 0.5)
    const saved = listener.mock.calls[0][0][0] as Record<string, unknown>
    expect(Object.keys(saved).sort()).toEqual(['channel', 'deviceId', 'deviceLabel', 'groupId', 'id', 'name', 'volume'])
  })
})

// ---------------------------------------------------------------------------- reconhecer aparelhos

class FakeMedia extends EventTarget {
  added = 0
  removed = 0
  override addEventListener(type: string, cb: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions): void {
    if (type === 'devicechange') this.added++
    super.addEventListener(type, cb, opts)
  }
  override removeEventListener(type: string, cb: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions): void {
    if (type === 'devicechange') this.removed++
    super.removeEventListener(type, cb, opts)
  }
  change(): void {
    this.dispatchEvent(new Event('devicechange'))
  }
}

function setupRec(initial: InputDevice[] = [dev('mic'), dev('usb')]) {
  const state = { devices: initial }
  const streams = new Map<string, FakeStream[]>()
  const openStream = vi.fn(async (deviceId: string) => {
    const s = new FakeStream()
    streams.set(deviceId, [...(streams.get(deviceId) ?? []), s])
    return s as unknown as MediaStream
  })
  const media = new FakeMedia()
  const hooks = {
    notice: vi.fn(),
    onChange: vi.fn(),
    openStream,
    listDevices: vi.fn(async () => ({ devices: state.devices, labelsAvailable: true })),
    media,
  } satisfies InputMixerHooks
  const mixer = new InputMixer(hooks)
  const ctx = { currentTime: 1 } as unknown as AudioContext
  const bus = new FakeNode()
  const configs: InputChannelConfig[][] = []
  mixer.onConfigChange((c) => configs.push([...c]))
  const change = async (devices: InputDevice[]) => {
    state.devices = devices
    media.change()
    await flush()
  }
  const cutGain = (id: string) => (mixer as unknown as { nodes: Map<string, { cut: FakeGain }> }).nodes.get(id)?.cut.gain
  const channel = (id: string) => mixer.snapshot.channels.find((c) => c.id === id)!
  return { mixer, hooks, openStream, streams, media, configs, change, cutGain, channel, attach: () => mixer.attach(ctx, bus as unknown as AudioNode) }
}

const noticesOf = (hooks: { notice: ReturnType<typeof vi.fn> }, level: string) =>
  hooks.notice.mock.calls.filter((c) => c[0] === level).map((c) => c[1])

describe('InputMixer: reconhecer aparelhos', () => {
  it('aparelho novo que nenhum canal usa: aviso info "Entrada disponível: <label>" e nada abre', async () => {
    const { mixer, hooks, openStream, change, attach } = setupRec([dev('mic')])
    mixer.load([cfg('a', 'mic')])
    await attach()
    await change([dev('mic'), dev('usb', 'Interface USB')])
    expect(noticesOf(hooks, 'info')).toEqual(['Entrada disponível: Interface USB'])
    expect(openStream).toHaveBeenCalledTimes(1)
    expect(mixer.snapshot.devices.map((d) => d.deviceId)).toEqual(['mic', 'usb'])
  })

  it('aparelho do canal sumiu: desconectado e UM aviso, venha o devicechange e depois o ended', async () => {
    const { mixer, hooks, streams, change, attach, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    await change([dev('usb')])
    streams.get('mic')![0].tracks[0].dispatchEvent(new Event('ended'))
    await flush()
    expect(channel('a').connection).toBe('desconectado')
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: a'])
  })

  it('aparelho do canal sumiu: UM aviso, venha o ended e depois o devicechange', async () => {
    const { mixer, hooks, streams, change, attach, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    streams.get('mic')![0].tracks[0].dispatchEvent(new Event('ended'))
    expect(channel('a').connection).toBe('desconectado')
    await change([dev('usb')])
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: a'])
  })

  it('só o ended (sem devicechange) também desconecta uma vez e solta os nós', async () => {
    const { mixer, hooks, streams, attach, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    const track = streams.get('mic')![0].tracks[0]
    track.dispatchEvent(new Event('ended'))
    track.dispatchEvent(new Event('ended'))
    expect(channel('a').connection).toBe('desconectado')
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: a'])
    expect((mixer as unknown as { nodes: Map<string, unknown> }).nodes.size).toBe(0)
  })

  it('o mesmo id voltou: reabre com volume e cortado de antes (aberto se estava aberto) e avisa "Entrada reconectada"', async () => {
    const { mixer, hooks, openStream, change, attach, cutGain, channel } = setupRec()
    mixer.load([cfg('a', 'mic', 0, 0.7), cfg('b', 'usb')])
    await attach()
    mixer.setCut('a', false)
    await change([dev('usb')])
    expect(channel('a').connection).toBe('desconectado')
    expect(channel('a').cut).toBe(false)
    await change([dev('mic'), dev('usb')])
    expect(openStream).toHaveBeenCalledTimes(3)
    expect(channel('a')).toMatchObject({ connection: 'ok', cut: false, volume: 0.7 })
    expect(cutGain('a')!.value).toBe(0) // nasce em 0 e sobe por rampa
    expect(cutGain('a')!.rampTarget).toBe(1)
    expect(noticesOf(hooks, 'warning')).toEqual(['Entrada reconectada: a'])
    expect(channel('b').cut).toBe(true)
  })

  it('o mesmo id voltou e o canal estava cortado: volta cortado', async () => {
    const { mixer, change, attach, cutGain, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    await change([dev('usb')])
    await change([dev('mic'), dev('usb')])
    expect(channel('a')).toMatchObject({ connection: 'ok', cut: true })
    expect(cutGain('a')!.rampTarget).toBeNull()
  })

  it('voltou só pelo nome (id novo, um aparelho com o nome): liga ao id novo, guarda o id e volta cortado', async () => {
    const { mixer, hooks, openStream, configs, change, attach, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    mixer.setCut('a', false)
    await change([dev('usb')])
    configs.length = 0
    await change([dev('usb'), { deviceId: 'mic-novo', label: 'mic', groupId: 'g-novo', named: true }])
    expect(openStream).toHaveBeenLastCalledWith('mic-novo')
    expect(channel('a')).toMatchObject({ deviceId: 'mic-novo', groupId: 'g-novo', connection: 'ok', cut: true })
    expect(configs.at(-1)![0]).toMatchObject({ deviceId: 'mic-novo', groupId: 'g-novo', deviceLabel: 'mic' })
    expect(noticesOf(hooks, 'warning')).toEqual(['Entrada reconectada: a'])
    expect(noticesOf(hooks, 'info')).toEqual([])
  })

  it('dois aparelhos com o nome e nenhum id: continua desconectado (e eles aparecem como disponíveis)', async () => {
    const { mixer, hooks, openStream, change, attach, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    await change([dev('usb')])
    await change([dev('x', 'mic'), dev('y', 'mic')])
    expect(channel('a').connection).toBe('desconectado')
    expect(channel('a').deviceId).toBe('mic')
    expect(openStream).toHaveBeenCalledTimes(1)
    expect(noticesOf(hooks, 'info')).toEqual(['Entrada disponível: mic', 'Entrada disponível: mic'])
  })

  it('getUserMedia recusado (NotAllowedError, NotReadableError): erro com o motivo em pt-BR; attach não lança', async () => {
    const { mixer, hooks, attach, channel } = setupRec()
    hooks.openStream.mockImplementation(async (id: string) => {
      throw Object.assign(new Error('x'), { name: id === 'mic' ? 'NotAllowedError' : 'NotReadableError' })
    })
    mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await expect(attach()).resolves.toBeUndefined()
    expect(channel('a')).toMatchObject({ connection: 'erro', error: 'a permissão de microfone foi negada' })
    expect(channel('b')).toMatchObject({ connection: 'erro', error: 'o aparelho está em uso por outro programa' })
    expect(noticesOf(hooks, 'error')).toEqual([
      '"a": a permissão de microfone foi negada',
      '"b": o aparelho está em uso por outro programa',
    ])
  })

  it('swapDevice num canal desconectado: liga ao aparelho escolhido, mantém nome e volume, volta cortado', async () => {
    const { mixer, openStream, change, attach, channel } = setupRec()
    mixer.load([{ ...cfg('a', 'mic', 0, 0.6), name: 'Voz' }])
    await attach()
    mixer.setCut('a', false)
    await change([dev('usb')])
    mixer.swapDevice('a', 'usb', 1)
    await flush()
    expect(openStream).toHaveBeenLastCalledWith('usb')
    expect(channel('a')).toMatchObject({ deviceId: 'usb', channel: 1, name: 'Voz', volume: 0.6, connection: 'ok', cut: true })
  })

  it('detach para de escutar devicechange e encerra todos os streams', async () => {
    const { mixer, hooks, streams, media, attach } = setupRec()
    mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await attach()
    expect(media.added).toBe(1)
    vi.useFakeTimers()
    mixer.detach()
    afterRamp()
    expect(media.removed).toBe(1)
    expect([...streams.values()].flat().every((s) => s.tracks[0].stopped)).toBe(true)
    const calls = hooks.listDevices.mock.calls.length
    media.change()
    vi.useRealTimers()
    await flush()
    expect(hooks.listDevices.mock.calls.length).toBe(calls)
  })

  it('erro ao listar no devicechange não escapa', async () => {
    const { mixer, hooks, media, attach } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    hooks.listDevices.mockRejectedValueOnce(new Error('falhou'))
    media.change()
    await flush()
    expect(mixer.snapshot.channels[0].connection).toBe('ok')
  })

  it('devicechange com a listagem pendente quando vem o detach: não mexe em nada', async () => {
    const { mixer, hooks, media, attach, channel } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    let release: (v: { devices: InputDevice[]; labelsAvailable: boolean }) => void = () => {}
    hooks.listDevices.mockImplementationOnce(() => new Promise((r) => (release = r)))
    media.change()
    mixer.detach()
    release({ devices: [], labelsAvailable: true })
    await flush()
    expect(channel('a').connection).toBe('aguardando')
    expect(hooks.notice).not.toHaveBeenCalled()
  })
})

describe('InputMixer: attach reconhece os aparelhos', () => {
  it('canal cujo aparelho não está na lista: desconectado, sem getUserMedia, com um aviso', async () => {
    const { mixer, hooks, openStream, attach, channel } = setupRec([dev('usb')])
    mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await attach()
    expect(openStream.mock.calls.map((c) => c[0])).toEqual(['usb'])
    expect(channel('a').connection).toBe('desconectado')
    expect(channel('b').connection).toBe('ok')
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: a'])
  })

  it('id renovado mas um só aparelho com o nome: religa ao id novo, guarda e fica cortado', async () => {
    const { mixer, openStream, configs, attach, channel } = setupRec([{ deviceId: 'novo', label: 'mic', groupId: 'g', named: true }])
    mixer.load([cfg('a', 'mic')])
    await attach()
    expect(openStream).toHaveBeenCalledWith('novo')
    expect(channel('a')).toMatchObject({ deviceId: 'novo', connection: 'ok', cut: true })
    expect(configs.at(-1)![0].deviceId).toBe('novo')
  })

  it('canal 0 e 1 do mesmo aparelho abrem um stream só', async () => {
    const { mixer, openStream, attach, channel } = setupRec([dev('usb')])
    mixer.load([cfg('l', 'usb', 0), cfg('r', 'usb', 1)])
    await attach()
    expect(openStream).toHaveBeenCalledTimes(1)
    expect([channel('l').connection, channel('r').connection]).toEqual(['ok', 'ok'])
  })

  it('falha ao listar: abre pelo id guardado, como antes', async () => {
    const { mixer, hooks, openStream, attach, channel } = setupRec()
    hooks.listDevices.mockRejectedValue(new Error('falhou'))
    mixer.load([cfg('a', 'mic')])
    await attach()
    expect(openStream).toHaveBeenCalledWith('mic')
    expect(channel('a').connection).toBe('ok')
  })

  it('deviceChannels vem de getSettings().channelCount da trilha (null se não souber) e nunca vai para a configuração', async () => {
    const { mixer, hooks, configs, attach, channel } = setupRec()
    hooks.openStream.mockImplementation(async (id: string) => {
      const s = new FakeStream()
      if (id === 'usb') Object.assign(s.tracks[0], { getSettings: () => ({ channelCount: 2 }) })
      return s as unknown as MediaStream
    })
    mixer.load([cfg('a', 'mic'), cfg('b', 'usb')])
    await attach()
    expect(channel('a').deviceChannels).toBeNull()
    expect(channel('b').deviceChannels).toBe(2)
    mixer.renameChannel('a', 'Voz')
    expect(JSON.stringify(configs.at(-1))).not.toContain('deviceChannels')
  })
})
