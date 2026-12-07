import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'
import { AudioEngine } from '../src/audio/AudioEngine'
import { CuePlayer } from '../src/audio/CuePlayer'
import { PreviewOutput, type PreviewOutputHooks } from '../src/audio/PreviewOutput'
import type { OutputState } from '../src/audio/types'
import { createCue } from '../src/domain/defaults'

// Web Audio de mentira (os testes rodam no Node): só o bastante para abrir o fone e tocar a prévia.

class FakeParam {
  value: number
  /** Alvo da última rampa agendada. */
  target: number | null = null
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(): void {}
  setValueAtTime(): void {}
  linearRampToValueAtTime(value: number): void {
    this.target = value
  }
}

class FakeNode extends EventTarget {
  readonly connections: unknown[] = []
  connect(target: unknown): void {
    this.connections.push(target)
  }
  disconnect(): void {}
}

const gains: FakeGain[] = []

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  readonly options: { gain?: number; channelCountMode?: string }
  constructor(_ctx: unknown, options: { gain?: number; channelCountMode?: string } = {}) {
    super()
    this.options = options
    this.gain = new FakeParam(options.gain ?? 1)
    gains.push(this)
  }
}

/** Filtro do equalizador da faixa (cada canal tem os seus, no contexto em que toca). */
class FakeBiquad extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 0)
  }
}

/** O teste decide se o próximo setSinkId abre o fone, falha ou demora. */
let sinkResult: () => Promise<void> = () => Promise.resolve()
const contexts: FakeContext[] = []

class FakeContext extends EventTarget {
  currentTime = 0
  state = 'running'
  sinkId = ''
  readonly destination = new FakeNode()
  constructor() {
    super()
    contexts.push(this)
  }
  setSinkId(id: string): Promise<void> {
    return sinkResult().then(() => {
      this.sinkId = id
    })
  }
  resume(): Promise<void> {
    return Promise.resolve()
  }
  close(): Promise<void> {
    this.state = 'closed'
    return Promise.resolve()
  }
  createMediaElementSource(): FakeNode {
    return new FakeNode()
  }
}

/** <audio> de mentira: pronto na hora, sem som. */
class FakeAudio extends EventTarget {
  preload = ''
  src = ''
  readyState = 4
  paused = true
  ended = false
  duration = 100
  error = null
  private time = 0
  get currentTime(): number {
    return this.time
  }
  set currentTime(value: number) {
    this.time = value
    queueMicrotask(() => this.dispatchEvent(new Event('seeked')))
  }
  play(): Promise<void> {
    this.paused = false
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
  }
  load(): void {}
  removeAttribute(): void {}
}

const cue = createCue({ id: 'c1', name: 'Hino', assetId: 'a1', trimIn: 10, trimOut: 60 })
const flush = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function setup() {
  const registry = new AssetRegistry()
  registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
  const mainPlayer = { play: vi.fn(() => 'ch-caixas'), stopMatching: vi.fn() }
  const notices: string[] = []
  const outputs: OutputState = {
    supported: true,
    deviceId: '',
    activeDeviceId: '',
    devices: [
      { deviceId: '', label: 'Padrão do sistema', groupId: '' },
      { deviceId: 'fone-1', label: 'Fone USB', groupId: 'g-fone' },
    ],
    labelsAvailable: true,
    missing: false,
  }
  const hooks: PreviewOutputHooks = {
    main: () => ({ ctx: { state: 'running' } as unknown as AudioContext, player: mainPlayer as unknown as CuePlayer }),
    resumeMain: () => undefined,
    outputs: () => outputs,
    onChange: () => undefined,
    notice: (_level, _scope, message) => {
      notices.push(message)
    },
  }
  return { preview: new PreviewOutput(registry, hooks), mainPlayer, notices, outputs }
}

beforeEach(() => {
  contexts.length = 0
  gains.length = 0
  sinkResult = () => Promise.resolve()
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeBiquad)
  vi.stubGlobal('Audio', FakeAudio)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('PreviewOutput: rota da prévia', () => {
  it('sem fone escolhido, a prévia sai nas caixas do evento (como antes)', async () => {
    const { preview, mainPlayer } = setup()
    expect(await preview.play(cue, 'start', 6)).toBe('ch-caixas')
    expect(mainPlayer.play).toHaveBeenCalledWith(expect.objectContaining({ id: 'preview:c1', trimIn: 10, trimOut: 16 }))
    expect(contexts).toHaveLength(0)
  })

  it('com fone: toca num segundo AudioContext, só depois do setSinkId, e nada vai para as caixas', async () => {
    const { preview, mainPlayer } = setup()
    preview.setDevice('fone-1')
    expect(preview.snapshot.route).toBe('phones')
    const id = await preview.play(cue, 'start', 6)
    expect(id).not.toBeNull()
    expect(contexts).toHaveLength(1)
    expect(contexts[0].sinkId).toBe('fone-1')
    expect(mainPlayer.play).not.toHaveBeenCalled()
    expect(preview.infos()).toEqual([expect.objectContaining({ id, cueId: 'preview:c1', name: 'Prévia no fone: Hino' })])
    await flush()
    // "Marcar aqui" e "Parar prévia" enxergam o canal do fone.
    expect(preview.positionOf('c1')).toBe(10)
    expect(preview.activeCount()).toBe(1)
  })

  it('saída do fone: volume da prévia direto no destino dele (sem Geral, MICROFONE nem limitador), com rampa', async () => {
    const { preview } = setup()
    preview.setDevice('fone-1')
    preview.setVolume(0)
    await preview.play(cue, 'start', 6)
    const out = gains.find((g) => g.options.channelCountMode === 'explicit')
    expect(out?.gain.value).toBe(0)
    expect(out?.connections).toEqual([contexts[0].destination])
    preview.setVolume(0.5)
    expect(out?.gain.target).toBe(0.5)
    expect(preview.snapshot.volume).toBe(0.5)
  })

  it('"Padrão do sistema" como fone: contexto próprio com setSinkId("")', async () => {
    const { preview } = setup()
    preview.setDevice('default')
    await preview.play(cue, 'start', 6)
    expect(contexts).toHaveLength(1)
    expect(contexts[0].sinkId).toBe('')
  })

  it('"Ouvir a volta" no fone: abre 3 s antes do fim do trecho e mantém o trecho (a volta e a parada: tests/vampPreview.test.ts)', async () => {
    const { preview, mainPlayer } = setup()
    preview.setDevice('fone-1')
    const id = await preview.play({ ...cue, vamp: true, vampStart: 20, vampEnd: 30 }, 'turn', 6)
    await flush()
    expect(mainPlayer.play).not.toHaveBeenCalled()
    expect(preview.positionOf('c1')).toBe(27)
    expect(preview.infos()).toEqual([expect.objectContaining({ id, cueId: 'preview:c1', vamp: 'repeating' })])
    // Sem trecho válido não há volta para ouvir: nada toca.
    expect(await preview.play({ ...cue, vamp: false }, 'turn', 6)).toBeNull()
  })

  it('clique na forma de onda: prévia a partir daquele ponto, ignorando o trecho, nas duas rotas', async () => {
    const { preview, mainPlayer } = setup()
    expect(await preview.play(cue, 72.5, 6)).toBe('ch-caixas')
    expect(mainPlayer.play).toHaveBeenCalledWith(expect.objectContaining({ id: 'preview:c1', trimIn: 72.5, trimOut: 78.5 }))
    preview.setDevice('fone-1')
    await preview.play(cue, 4, 6)
    await flush()
    expect(preview.positionOf('c1')).toBe(4) // antes do Começo (10 s) da faixa
  })
})

describe('prévias seguidas (anti-clique-duplo só nas faixas do roteiro)', () => {
  /** Rota "mesmas caixas" com um CuePlayer de verdade (a proteção de 400 ms mora nele). */
  function withRealPlayer() {
    const registry = new AssetRegistry()
    registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
    const ctx = new FakeContext()
    const player = new CuePlayer({
      ctx: ctx as unknown as AudioContext,
      output: new FakeNode() as unknown as AudioNode,
      registry,
      loopCrossfade: () => 0,
      onChange: () => undefined,
      notice: () => undefined,
      onFollowDue: () => undefined,
      onFollowCommitted: () => undefined,
    })
    const hooks: PreviewOutputHooks = {
      main: () => ({ ctx: ctx as unknown as AudioContext, player }),
      resumeMain: () => undefined,
      outputs: () => ({ supported: true, deviceId: '', activeDeviceId: '', devices: [], labelsAvailable: false, missing: false }),
      onChange: () => undefined,
      notice: () => undefined,
    }
    return { preview: new PreviewOutput(registry, hooks), player }
  }

  it('duas prévias em menos de 400 ms: a segunda toca e substitui a primeira', async () => {
    const { preview, player } = withRealPlayer()
    const first = await preview.play(cue, 'start', 6)
    const second = await preview.play(cue, 40, 6)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
    await flush()
    expect(player.activeCount()).toBe(1)
    expect(player.infos().find((ch) => ch.id === second)).toMatchObject({ cueId: 'preview:c1' })
    expect(player.positionOf('c1')).toBe(40)
  })

  it('a mesma faixa disparada duas vezes em menos de 400 ms continua protegida', () => {
    const { player } = withRealPlayer()
    expect(player.play(cue)).not.toBeNull()
    expect(player.play(cue)).toBeNull()
  })
})

describe('PreviewOutput: parar', () => {
  it('parar a prévia interrompe a do fone (e a das caixas)', async () => {
    const { preview, mainPlayer } = setup()
    preview.setDevice('fone-1')
    await preview.play(cue, 'start', 6)
    await flush()
    preview.stop()
    expect(preview.activeCount()).toBe(0)
    expect(mainPlayer.stopMatching).toHaveBeenCalled()
  })

  it('PARAR TUDO, troca de evento e o editor param a prévia no fone', () => {
    const engine = AudioEngine.get()
    const stop = vi.spyOn(engine.preview, 'stop')
    engine.panic()
    engine.resetForProject()
    engine.stopPreview()
    expect(stop).toHaveBeenCalledTimes(3)
  })

  it('PARAR TUDO enquanto o fone ainda abre: a prévia não começa depois', async () => {
    let open: () => void = () => undefined
    sinkResult = () =>
      new Promise<void>((resolve) => {
        open = resolve
      })
    const { preview } = setup()
    preview.setDevice('fone-1')
    const pending = preview.play(cue, 'start', 6)
    preview.stop()
    open()
    expect(await pending).toBeNull()
    expect(preview.infos()).toEqual([])
  })

  it('trocar para "Mesmas caixas" para a prévia e fecha o fone', async () => {
    const { preview } = setup()
    preview.setDevice('fone-1')
    await preview.play(cue, 'start', 6)
    preview.setDevice('')
    expect(preview.snapshot.route).toBe('main')
    expect(preview.infos()).toEqual([])
    await flush(80)
    expect(contexts[0].state).toBe('closed')
  })

  it('fone ocioso fecha sozinho; o próximo "Ouvir" abre outro contexto', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { preview } = setup()
    preview.setDevice('fone-1')
    await preview.play(cue, 'start', 6)
    preview.stop()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(contexts[0].state).toBe('closed')
    await preview.play(cue, 'end', 6)
    expect(contexts).toHaveLength(2)
  })

  it('prévia que não toca (áudio fora do registro): o fone fecha sozinho do mesmo jeito', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { preview, notices } = setup()
    preview.setDevice('fone-1')
    const lost = createCue({ id: 'c2', name: 'Valsa', assetId: 'fora-do-registro' })
    expect(await preview.play(lost, 'start', 6)).toBeNull()
    expect(notices.at(-1)).toContain('"Prévia no fone: Valsa" não tem arquivo de áudio')
    expect(contexts).toHaveLength(1)
    expect(contexts[0].state).toBe('running')
    await vi.advanceTimersByTimeAsync(25_000)
    expect(contexts[0].state).toBe('closed')
  })
})

describe('PreviewOutput: fone ausente nunca cai nas caixas do evento', () => {
  it('fone que não abre (setSinkId falha): não toca em lugar nenhum, avisa e fica indisponível', async () => {
    const { preview, mainPlayer, notices } = setup()
    sinkResult = () => Promise.reject(new DOMException('Requested device not found', 'NotFoundError'))
    preview.setDevice('fone-1')
    expect(await preview.play(cue, 'start', 6)).toBeNull()
    expect(mainPlayer.play).not.toHaveBeenCalled()
    expect(contexts[0].state).toBe('closed')
    expect(preview.snapshot).toMatchObject({ missing: true, route: 'unavailable' })
    expect(notices.at(-1)).toBe('Fone USB não está ligado. A prévia não toca até ele voltar. Reconecte-o ou troque em Ajustes de áudio.')
    expect(preview.infos()).toEqual([])
  })

  it('fone fora da lista: usa o nome salvo; sem nome, "O fone da prévia"; nada do texto técnico', async () => {
    sinkResult = () => Promise.reject(new DOMException('Requested device not found', 'NotFoundError'))
    const a = setup()
    a.preview.setDevice('fone-9', 'Fone do palco')
    await a.preview.play(cue, 'start', 6)
    expect(a.notices.at(-1)).toBe('Fone do palco não está ligado. A prévia não toca até ele voltar. Reconecte-o ou troque em Ajustes de áudio.')
    const b = setup()
    b.preview.setDevice('fone-9')
    await b.preview.play(cue, 'start', 6)
    expect(b.notices.at(-1)).toBe('O fone da prévia não está ligado. A prévia não toca até ele voltar. Reconecte-o ou troque em Ajustes de áudio.')
    expect(b.preview.knownLabel('fone-1')).toBe('Fone USB')
    expect(b.preview.knownLabel('fone-9')).toBe('')
  })

  it('indisponível: o próximo "Ouvir" confere de novo e, com o fone de volta, toca nele', async () => {
    const { preview, mainPlayer, notices } = setup()
    sinkResult = () => Promise.reject(new DOMException('Requested device not found', 'NotFoundError'))
    preview.setDevice('fone-1')
    await preview.play(cue, 'start', 6)
    sinkResult = () => Promise.resolve()
    expect(await preview.play(cue, 'start', 6)).not.toBeNull()
    expect(preview.snapshot).toMatchObject({ missing: false, route: 'phones' })
    expect(notices.at(-1)).toBe('Fone USB voltou.')
    expect(mainPlayer.play).not.toHaveBeenCalled()
  })

  it('fone some no meio da prévia: para na hora, fecha o contexto; volta: libera de novo', async () => {
    const { preview, mainPlayer, notices, outputs } = setup()
    preview.setDevice('fone-1')
    await preview.play(cue, 'start', 6)
    await flush()
    outputs.devices = [{ deviceId: '', label: 'Padrão do sistema', groupId: '' }]
    preview.syncDevices()
    expect(preview.infos()).toEqual([])
    expect(preview.snapshot.route).toBe('unavailable')
    expect(notices.at(-1)).toBe('Fone USB foi desligado. A prévia parou e não vai para as caixas do evento.')
    await flush(80)
    expect(contexts[0].state).toBe('closed')
    // Enquanto ele não volta, "Ouvir" não toca em lugar nenhum (nem tenta abrir o contexto).
    expect(await preview.play(cue, 'end', 6)).toBeNull()
    expect(contexts).toHaveLength(1)
    expect(mainPlayer.play).not.toHaveBeenCalled()
    outputs.devices = [...outputs.devices, { deviceId: 'fone-1', label: 'Fone USB', groupId: 'g-fone' }]
    preview.syncDevices()
    expect(preview.snapshot.route).toBe('phones')
    expect(notices.at(-1)).toBe('Fone USB voltou.')
  })

  it('fone some enquanto o contexto dele abre: não abre, nada toca', async () => {
    let open: () => void = () => undefined
    sinkResult = () =>
      new Promise<void>((resolve) => {
        open = resolve
      })
    const { preview, mainPlayer, outputs } = setup()
    preview.setDevice('fone-1')
    const pending = preview.play(cue, 'start', 6)
    outputs.devices = [{ deviceId: '', label: 'Padrão do sistema', groupId: '' }]
    preview.syncDevices()
    open()
    expect(await pending).toBeNull()
    expect(contexts[0].state).toBe('closed')
    expect(preview.infos()).toEqual([])
    expect(preview.snapshot.route).toBe('unavailable')
    expect(mainPlayer.play).not.toHaveBeenCalled()
  })

  it('sem os nomes das saídas a lista não é confiável: quem decide é o setSinkId', () => {
    const { preview, outputs } = setup()
    outputs.labelsAvailable = false
    outputs.devices = []
    preview.setDevice('fone-1')
    expect(preview.snapshot.route).toBe('phones')
  })

  it('erro no contexto do fone (dispositivo falhou): para a prévia e fica indisponível', async () => {
    const { preview, mainPlayer, notices } = setup()
    preview.setDevice('fone-1')
    await preview.play(cue, 'start', 6)
    await flush()
    contexts[0].dispatchEvent(new Event('error'))
    expect(preview.infos()).toEqual([])
    expect(preview.snapshot.route).toBe('unavailable')
    expect(notices.at(-1)).toBe('Fone USB falhou. A prévia parou e não vai para as caixas do evento.')
    expect(mainPlayer.play).not.toHaveBeenCalled()
  })

  it('navegador sem escolha de saída: com fone escolhido, a prévia fica indisponível', async () => {
    vi.stubGlobal('AudioContext', class {})
    const { preview, mainPlayer, notices } = setup()
    preview.setDevice('fone-1')
    expect(preview.snapshot.route).toBe('unavailable')
    expect(await preview.play(cue, 'start', 6)).toBeNull()
    expect(mainPlayer.play).not.toHaveBeenCalled()
    expect(notices.at(-1)).toMatch(/não toca a prévia no fone/)
  })
})
