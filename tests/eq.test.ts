import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'
import { AudioEngine } from '../src/audio/AudioEngine'
import { CuePlayer } from '../src/audio/CuePlayer'
import { buildPreviewCue, padPreviewCue } from '../src/audio/decisions'
import { EQ_RAMP, createEqChain } from '../src/audio/eq'
import { createMasterChain, type MasterChain } from '../src/audio/masterChain'
import { DEFAULT_SETTINGS, createCue, createPad } from '../src/domain/defaults'
import type { EqBands } from '../src/domain/types'

// Web Audio de mentira (os testes rodam no Node): registra cada nó criado, as ligações e o que é
// agendado nos parâmetros, para conferir os filtros e as rampas do equalizador.

type ParamCall = { op: 'cancel' | 'set' | 'ramp'; value?: number; time: number }

class FakeParam {
  value: number
  readonly calls: ParamCall[] = []
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(time: number): void {
    this.calls.push({ op: 'cancel', time })
  }
  setValueAtTime(value: number, time: number): void {
    this.value = value
    this.calls.push({ op: 'set', value, time })
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'ramp', value, time })
  }
}

class FakeNode extends EventTarget {
  readonly ctx: unknown
  readonly connections: unknown[] = []
  disconnected = false
  constructor(ctx?: unknown) {
    super()
    this.ctx = ctx
  }
  connect(target: unknown): unknown {
    this.connections.push(target)
    return target
  }
  disconnect(): void {
    this.disconnected = true
  }
}

const gains: FakeGain[] = []
const biquads: FakeBiquad[] = []
const contexts: FakeContext[] = []

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(ctx: unknown, options: { gain?: number } = {}) {
    super(ctx)
    this.gain = new FakeParam(options.gain ?? 1)
    gains.push(this)
  }
}

class FakeBiquad extends FakeNode {
  readonly type: BiquadFilterType
  readonly frequency: FakeParam
  readonly Q: FakeParam
  readonly gain: FakeParam
  constructor(ctx: unknown, options: BiquadFilterOptions = {}) {
    super(ctx)
    this.type = options.type ?? 'lowpass'
    this.frequency = new FakeParam(options.frequency ?? 350)
    this.Q = new FakeParam(options.Q ?? 1)
    this.gain = new FakeParam(options.gain ?? 0)
    biquads.push(this)
  }
}

class FakeCompressor extends FakeNode {
  reduction = 0
}

class FakeAnalyser extends FakeNode {
  getFloatTimeDomainData(): void {}
}

class FakeContext extends EventTarget {
  currentTime = 10
  state = 'running'
  sampleRate = 48000
  baseLatency = 0
  outputLatency = 0
  sinkId = ''
  readonly destination = new FakeNode()
  constructor() {
    super()
    contexts.push(this)
  }
  setSinkId(id: string): Promise<void> {
    this.sinkId = id
    return Promise.resolve()
  }
  resume(): Promise<void> {
    return Promise.resolve()
  }
  close(): Promise<void> {
    this.state = 'closed'
    return Promise.resolve()
  }
  createMediaElementSource(): FakeNode {
    return new FakeNode(this)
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

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const gainsOf = (filters: readonly FakeBiquad[]): number[] => filters.map((f) => f.gain.value)
const ramps = (param: FakeParam): ParamCall[] => param.calls.filter((call) => call.op === 'ramp')
const FLAT: EqBands = { low: 0, mid: 0, high: 0 }

beforeEach(() => {
  gains.length = 0
  biquads.length = 0
  contexts.length = 0
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeBiquad)
  vi.stubGlobal('DynamicsCompressorNode', FakeCompressor)
  vi.stubGlobal('WaveShaperNode', FakeNode)
  vi.stubGlobal('ChannelSplitterNode', FakeNode)
  vi.stubGlobal('AnalyserNode', FakeAnalyser)
  vi.stubGlobal('Audio', FakeAudio)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  AudioEngine.disposeInstance()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('filtros do equalizador', () => {
  it('três filtros em série: graves (prateleira 100 Hz), médios (sino 1 kHz, Q 0,7), agudos (prateleira 8 kHz)', () => {
    const chain = createEqChain(new FakeContext() as unknown as AudioContext, { low: 3, mid: -4.5, high: 12 })
    const [low, mid, high] = biquads
    expect(biquads).toHaveLength(3)
    expect([low.type, low.frequency.value]).toEqual(['lowshelf', 100])
    expect([mid.type, mid.frequency.value, mid.Q.value]).toEqual(['peaking', 1000, 0.7])
    expect([high.type, high.frequency.value]).toEqual(['highshelf', 8000])
    expect(gainsOf(biquads)).toEqual([3, -4.5, 12])
    expect(chain.input).toBe(low)
    expect(low.connections).toEqual([mid])
    expect(mid.connections).toEqual([high])
    expect(chain.output).toBe(high)
    expect(chain.filters).toEqual([low, mid, high])
  })

  it('zerado, os filtros ficam na cadeia em 0 dB (o som passa intacto); mexer nunca liga nem desliga nó', () => {
    const chain = createEqChain(new FakeContext() as unknown as AudioContext, FLAT)
    expect(gainsOf(biquads)).toEqual([0, 0, 0])
    chain.set({ low: 6, mid: -6, high: 3 }, 10)
    chain.set(FLAT, 11)
    expect(biquads.map((f) => f.connections.length)).toEqual([1, 1, 0])
    expect(biquads.some((f) => f.disconnected)).toBe(false)
  })

  it('com o som passando: só a faixa que mudou, numa rampa curta que parte do valor atual (alvo negativo vale)', () => {
    const chain = createEqChain(new FakeContext() as unknown as AudioContext, { low: 3, mid: 0, high: 0 })
    const [low, mid, high] = biquads
    low.gain.value = 2.2 // no meio de uma rampa anterior
    chain.set({ low: -6, mid: 0, high: 0 }, 5)
    expect(low.gain.calls).toEqual([
      { op: 'cancel', time: 5 },
      { op: 'set', value: 2.2, time: 5 },
      { op: 'ramp', value: -6, time: 5 + EQ_RAMP },
    ])
    expect(mid.gain.calls).toEqual([])
    expect(high.gain.calls).toEqual([])
    // O mesmo valor de novo (o slider manda o que já está lá): nada é reagendado.
    chain.set({ low: -6, mid: 0, high: 0 }, 6)
    expect(low.gain.calls).toHaveLength(3)
    // Rampa curta: some com o degrau (estalo) sem atrasar o ajuste.
    expect(EQ_RAMP).toBeGreaterThanOrEqual(0.02)
    expect(EQ_RAMP).toBeLessThanOrEqual(0.1)
  })

  it('fora de ±12 dB vai ao limite; inválido vira 0 dB, nunca um extremo', () => {
    const chain = createEqChain(new FakeContext() as unknown as AudioContext, { low: 40, mid: Number.NaN, high: -99 })
    expect(gainsOf(biquads)).toEqual([12, 0, -12])
    chain.set({ low: Number.POSITIVE_INFINITY, mid: 1.26, high: -12 } as EqBands, 3)
    expect(ramps(biquads[0].gain).at(-1)?.value).toBe(0)
    expect(ramps(biquads[1].gain).at(-1)?.value).toBe(1.5) // no passo de 0,5 dB
    expect(ramps(biquads[2].gain)).toEqual([])
    createEqChain(new FakeContext() as unknown as AudioContext, undefined as unknown as EqBands)
    expect(gainsOf(biquads.slice(3))).toEqual([0, 0, 0])
  })

  it('canal ainda mudo (pré-armado): os ganhos valem na hora, sem rampa', () => {
    const chain = createEqChain(new FakeContext() as unknown as AudioContext, FLAT)
    chain.prime({ low: 5, mid: 0, high: -2 }, 7)
    expect(gainsOf(biquads)).toEqual([5, 0, -2])
    expect(biquads.flatMap((f) => ramps(f.gain))).toEqual([])
  })
})

describe('equalizador da faixa no disparo', () => {
  function setup() {
    const ctx = new FakeContext()
    const output = new FakeNode(ctx)
    const registry = new AssetRegistry()
    registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
    registry.setBlob('a2', new Blob([new Uint8Array([1, 2, 3])]), 100)
    const player = new CuePlayer({
      ctx: ctx as unknown as AudioContext,
      output: output as unknown as AudioNode,
      registry,
      loopCrossfade: () => 1,
      onChange: () => undefined,
      notice: () => undefined,
      onFollowDue: () => undefined,
      onFollowCommitted: () => undefined,
    })
    return { ctx, output, player }
  }

  it('volume → graves → médios → agudos → barramento das músicas, com os ganhos da faixa', () => {
    const { output, player } = setup()
    player.play(createCue({ id: 'c1', name: 'Hino', assetId: 'a1', eq: { low: 4, mid: 0, high: -3 } }))
    const [low, mid, high] = biquads
    expect(biquads).toHaveLength(3)
    expect(gainsOf(biquads)).toEqual([4, 0, -3])
    expect(gains.filter((g) => g.connections.includes(low))).toHaveLength(1) // o volume da faixa
    expect(low.connections).toEqual([mid])
    expect(mid.connections).toEqual([high])
    expect(high.connections).toEqual([output])
  })

  it('mexer com a faixa tocando: rampa curta nos filtros dela e da prévia dela; as outras faixas não mudam', async () => {
    const { ctx, player } = setup()
    const hino = createCue({ id: 'c1', name: 'Hino', assetId: 'a1' })
    player.play(hino)
    player.play(createCue({ id: 'c2', name: 'Valsa', assetId: 'a2' }))
    player.play(buildPreviewCue(hino, 'start', 6, 100))
    await flush()
    const [hinoFilters, valsaFilters, previewFilters] = [biquads.slice(0, 3), biquads.slice(3, 6), biquads.slice(6, 9)]
    ctx.currentTime = 12
    player.setCueEq('c1', { low: 0, mid: 2, high: 0 })
    for (const filters of [hinoFilters, previewFilters]) {
      expect(ramps(filters[1].gain)).toEqual([{ op: 'ramp', value: 2, time: 12 + EQ_RAMP }])
      expect(ramps(filters[0].gain)).toEqual([])
    }
    expect(valsaFilters.flatMap((f) => f.gain.calls)).toEqual([])
  })

  it('faixa pré-armada (ainda muda): o equalizador vale na hora, e o TOCAR usa o da versão atual da faixa', () => {
    const { player } = setup()
    const cue = createCue({ id: 'c1', name: 'Hino', assetId: 'a1' })
    player.arm(cue)
    player.setCueEq('c1', { low: 5, mid: 0, high: 0 })
    expect(gainsOf(biquads)).toEqual([5, 0, 0])
    player.play({ ...cue, eq: { low: -2, mid: 1, high: 0 } })
    expect(biquads).toHaveLength(3) // o mesmo canal, já carregado
    expect(gainsOf(biquads)).toEqual([-2, 1, 0])
    expect(biquads.flatMap((f) => ramps(f.gain))).toEqual([])
  })

  it('a prévia leva o equalizador da faixa; o efeito não tem equalizador próprio', () => {
    const cue = createCue({ id: 'c1', assetId: 'a1', eq: { low: 3, mid: 0, high: -1 } })
    expect(buildPreviewCue(cue, 'start', 6, 100).eq).toEqual({ low: 3, mid: 0, high: -1 })
    expect(buildPreviewCue(cue, 42, 6, 100).eq).toEqual({ low: 3, mid: 0, high: -1 })
    expect(padPreviewCue(createPad('A', 0, { assetId: 'a2' })).eq).toEqual(FLAT)
  })
})

describe('equalizador do Geral', () => {
  it('fica no master: volume Geral → equalizador → limitador, começando com o EQ salvo', () => {
    const chain = createMasterChain(new FakeContext() as unknown as AudioContext, 1, { low: 2, mid: 0, high: -1.5 })
    const [low, , high] = biquads
    expect(biquads).toHaveLength(3)
    expect(gainsOf(biquads)).toEqual([2, 0, -1.5])
    expect((chain.masterGain as unknown as FakeGain).connections).toEqual([low])
    expect(high.connections).toEqual([chain.limiter])
    chain.dispose()
    expect(biquads.every((f) => f.disconnected)).toBe(true)
  })

  it('mexer nos Ajustes vai em rampa curta, só na faixa que mudou; outros ajustes não mexem nele', async () => {
    const engine = AudioEngine.get()
    engine.applySettings({ ...DEFAULT_SETTINGS, masterEq: { low: 3, mid: 0, high: 0 } })
    await engine.activate()
    const ctx = contexts[0]
    const master = biquads.slice(0, 3)
    expect(gainsOf(master)).toEqual([3, 0, 0]) // o EQ salvo vale desde a ativação
    ctx.currentTime = 20
    engine.applySettings({ ...DEFAULT_SETTINGS, masterEq: { low: 3, mid: -2, high: 0 } })
    expect(ramps(master[1].gain)).toEqual([{ op: 'ramp', value: -2, time: 20 + EQ_RAMP }])
    expect([...master[0].gain.calls, ...master[2].gain.calls]).toEqual([])
    engine.applySettings({ ...DEFAULT_SETTINGS, masterEq: { low: 3, mid: -2, high: 0 }, duckLevel: 0.3 })
    expect(master.flatMap((f) => ramps(f.gain))).toHaveLength(1)
  })

  it('prévia nas caixas: leva o equalizador da faixa e segue para o barramento (e o Geral) do evento', async () => {
    const engine = AudioEngine.get()
    await engine.activate()
    engine.registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
    const cue = createCue({ id: 'c1', name: 'Hino', assetId: 'a1', eq: { low: -3, mid: 1.5, high: 0 } })
    expect(await engine.previewCue(cue, 'start')).not.toBeNull()
    const preview = biquads.slice(3) // depois dos 3 do Geral
    expect(gainsOf(preview)).toEqual([-3, 1.5, 0])
    const chain = (engine as unknown as { chain: MasterChain }).chain
    expect(preview[2].connections).toEqual([chain.musicBus])
  })

  it('prévia no fone: leva o equalizador da faixa, mas não passa pelo do Geral; mexer na faixa vale na prévia', async () => {
    const engine = AudioEngine.get()
    engine.applySettings({ ...DEFAULT_SETTINGS, masterEq: { low: 6, mid: 0, high: 0 } })
    await engine.activate()
    engine.registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
    engine.preview.setDevice('fone-1')
    const cue = createCue({ id: 'c1', name: 'Hino', assetId: 'a1', eq: { low: -3, mid: 1.5, high: 0 } })
    expect(await engine.previewCue(cue, 'start')).not.toBeNull()
    await flush()
    const phones = contexts[1]
    expect(phones.sinkId).toBe('fone-1')
    const inPhones = biquads.filter((f) => f.ctx === phones)
    expect(gainsOf(inPhones)).toEqual([-3, 1.5, 0]) // só os 3 da faixa: nada do Geral no fone
    const phonesOut = gains.find((g) => g.ctx === phones && g.connections.includes(phones.destination))
    expect(inPhones[2].connections).toEqual([phonesOut])

    phones.currentTime = 30
    engine.setCueEq('c1', { low: 0, mid: 1.5, high: 0 })
    expect(ramps(inPhones[0].gain)).toEqual([{ op: 'ramp', value: 0, time: 30 + EQ_RAMP }])
    expect(biquads.slice(0, 3).flatMap((f) => f.gain.calls)).toEqual([]) // o Geral não mexeu
  })
})
