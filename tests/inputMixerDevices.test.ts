import { describe, expect, it, vi } from 'vitest'
import { InputMixer, type InputMixerHooks } from '../src/audio/InputMixer'
import { FakeGain, FakeNode, FakeStream, afterRamp, cfg, dev, flush, installAudioFakes } from './fakeInputAudio'
import type { InputChannelConfig, InputDevice } from '../src/audio/types'

installAudioFakes()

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
  return { mixer, hooks, state, openStream, streams, media, configs, change, cutGain, channel, attach: () => mixer.attach(ctx, bus as unknown as AudioNode) }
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
    // Um passo de reconciliação: um aviso só, com cada canal e o motivo dele.
    expect(noticesOf(hooks, 'error')).toEqual([
      '"a": a permissão de microfone foi negada; "b": o aparelho está em uso por outro programa',
    ])
  })

  it('abertura recusada em dois aparelhos pelo mesmo motivo: um aviso com os nomes juntos', async () => {
    const { mixer, hooks, attach } = setupRec()
    hooks.openStream.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    mixer.load([{ ...cfg('a', 'mic'), name: 'Voz' }, { ...cfg('g', 'usb', 0), name: 'Guitarra' }, { ...cfg('v', 'usb', 1), name: 'Violão' }])
    await attach()
    expect(noticesOf(hooks, 'error')).toEqual(['"Voz", "Guitarra", "Violão": a permissão de microfone foi negada'])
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

describe('InputMixer: abertura em andamento e aparelho que some', () => {
  /** openStream de 'mic' fica pendente até o teste resolver ou rejeitar. */
  function pendingMic() {
    const s = setupRec()
    let resolve: (v: MediaStream) => void = () => {}
    let reject: (e: unknown) => void = () => {}
    s.hooks.openStream.mockImplementation(
      (id: string) =>
        new Promise<MediaStream>((res, rej) => {
          if (id !== 'mic') return res(new FakeStream() as unknown as MediaStream)
          resolve = res
          reject = rej
        }),
    )
    return { ...s, resolve: () => resolve(new FakeStream() as unknown as MediaStream), reject: () => reject(Object.assign(new Error('x'), { name: 'NotReadableError' })) }
  }

  it('o aparelho some com a abertura pendente e ela falha: desconectado e UM aviso (nada de "erro")', async () => {
    const s = pendingMic()
    s.mixer.load([cfg('a', 'mic')])
    const done = s.attach()
    await flush()
    await s.change([dev('usb')])
    expect(s.channel('a').connection).toBe('desconectado')
    s.reject()
    await done
    expect(s.channel('a')).toMatchObject({ connection: 'desconectado', error: null })
    expect(noticesOf(s.hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: a'])
    // Quando o aparelho volta, o canal reabre (não fica preso em "erro").
    s.hooks.openStream.mockImplementation(async () => new FakeStream() as unknown as MediaStream)
    await s.change([dev('mic'), dev('usb')])
    expect(s.channel('a').connection).toBe('ok')
  })

  it('o aparelho some com a abertura pendente e ela dá certo: continua desconectado, sem som e sem nó', async () => {
    const s = pendingMic()
    s.mixer.load([cfg('a', 'mic')])
    s.mixer.setCut('a', false)
    const done = s.attach()
    await flush()
    await s.change([dev('usb')])
    s.resolve()
    await done
    expect(s.channel('a').connection).toBe('desconectado')
    expect(s.cutGain('a')).toBeUndefined()
    expect(noticesOf(s.hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: a'])
    expect(noticesOf(s.hooks, 'warning')).toEqual([])
  })

  it('ended e depois outro canal no mesmo aparelho: o canal antigo não volta sozinho', async () => {
    const { mixer, streams, attach, channel, cutGain } = setupRec()
    mixer.load([cfg('a', 'mic')])
    await attach()
    streams.get('mic')![0].tracks[0].dispatchEvent(new Event('ended'))
    const novo = mixer.addChannel({ deviceId: 'mic', channel: 1, name: 'Outro' })!
    await flush()
    expect(channel('a').connection).toBe('desconectado')
    expect(cutGain('a')).toBeUndefined()
    expect(channel(novo).connection).toBe('ok')
  })
})

describe('InputMixer: ids ocultos e reconciliação ao listar', () => {
  it('lista sem ids (antes da permissão): abre os canais pelo id guardado, sem desconectar', async () => {
    const getUserMedia = vi.fn(async () => new FakeStream() as unknown as MediaStream)
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        enumerateDevices: async () => [{ kind: 'audioinput', deviceId: '', label: '', groupId: '' }],
      },
    })
    const mixer = new InputMixer({ notice: vi.fn(), onChange: vi.fn() })
    mixer.load([cfg('a', 'mic')])
    await mixer.attach({ currentTime: 1 } as unknown as AudioContext, new FakeNode() as unknown as AudioNode)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(mixer.snapshot.channels[0].connection).toBe('ok')
  })

  it('revealNames diz se a permissão foi dada, negada ou se não há aparelho de entrada', async () => {
    const s = setupRec()
    const getUserMedia = vi.fn()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    const stream = new FakeStream()
    getUserMedia.mockResolvedValueOnce(stream)
    expect(await s.mixer.revealNames()).toBe('granted')
    expect(stream.tracks[0].stopped).toBe(true)
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    expect(await s.mixer.revealNames()).toBe('denied')
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotFoundError' }))
    expect(await s.mixer.revealNames()).toBe('missing')
    expect(s.hooks.listDevices).toHaveBeenCalledTimes(3) // relê a lista nos três casos
  })

  it('revealNames com o aparelho agora visível reabre o canal desconectado', async () => {
    const s = setupRec([dev('usb')])
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => new FakeStream() } })
    s.mixer.load([cfg('a', 'mic')])
    await s.attach()
    expect(s.channel('a').connection).toBe('desconectado')
    s.state.devices = [dev('mic'), dev('usb')]
    await s.mixer.revealNames()
    expect(s.channel('a').connection).toBe('ok')
    expect(noticesOf(s.hooks, 'warning')).toEqual(['Entrada reconectada: a'])
  })
})

describe('InputMixer: um aviso por tipo, com os nomes juntos', () => {
  const placa = () => [{ ...cfg('g', 'usb', 0), name: 'Guitarra' }, { ...cfg('v', 'usb', 1), name: 'Violão' }]

  it('o ended de uma placa com 2 canais: UM aviso com os dois nomes', async () => {
    const { mixer, hooks, streams, attach, channel } = setupRec()
    mixer.load(placa())
    await attach()
    streams.get('usb')![0].tracks[0].dispatchEvent(new Event('ended'))
    expect([channel('g').connection, channel('v').connection]).toEqual(['desconectado', 'desconectado'])
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: Guitarra, Violão'])
  })

  it('devicechange: a placa sai e volta, um aviso de cada tipo com os dois nomes', async () => {
    const { mixer, hooks, change, attach } = setupRec()
    mixer.load(placa())
    await attach()
    await change([dev('mic')])
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: Guitarra, Violão'])
    await change([dev('mic'), dev('usb')])
    expect(noticesOf(hooks, 'warning')).toEqual(['Entrada reconectada: Guitarra, Violão'])
  })

  it('attach com dois canais sem aparelho: UM aviso de desconectada com os dois nomes', async () => {
    const { mixer, hooks, attach } = setupRec([dev('mic')])
    mixer.load(placa())
    await attach()
    expect(noticesOf(hooks, 'error')).toEqual(['ENTRADA DESCONECTADA: Guitarra, Violão'])
  })
})
