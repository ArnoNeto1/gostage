import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MICRO_FADE } from '../src/audio/constants'
import { PadPlayer } from '../src/audio/PadPlayer'
import { DEFAULT_SETTINGS, createPad } from '../src/domain/defaults'
import type { Pad } from '../src/domain/types'
import { ALIGNMENT_DBFS, SYNTHS, type SynthId } from '../src/library/synths'

// Web Audio de mentira (os testes rodam no Node): só registra o que o PadPlayer agenda.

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
    this.calls.push({ op: 'set', value, time })
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'ramp', value, time })
  }
}

class FakeNode {
  connect(): void {}
  disconnect(): void {}
}

const gains: FakeGain[] = []
const sources: FakeSource[] = []

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
    gains.push(this)
  }
}

class FakeSource extends FakeNode {
  readonly buffer: unknown
  readonly loop: boolean
  readonly loopStart: number
  readonly loopEnd: number
  started: number[] | null = null
  onended: (() => void) | null = null
  constructor(_ctx: unknown, options: { buffer?: unknown; loop?: boolean; loopStart?: number; loopEnd?: number }) {
    super()
    this.buffer = options.buffer
    this.loop = options.loop ?? false
    this.loopStart = options.loopStart ?? 0
    this.loopEnd = options.loopEnd ?? 0
    sources.push(this)
  }
  start(...args: number[]): void {
    this.started = args
  }
  stop(): void {}
}

const ctx = { currentTime: 10 }
const buffer = { duration: 8 } as AudioBuffer

/** Dispara um efeito de 8 s no instante 10 s e devolve a voz criada (fonte + envelope). */
function trigger(patch: Partial<Pad>) {
  const player = new PadPlayer(ctx as unknown as AudioContext, new FakeNode() as unknown as AudioNode, () => undefined)
  const pad = createPad('A', 0, { id: 'efeito', assetId: 'a1', ...patch })
  player.trigger(pad, buffer)
  return { player, source: sources[sources.length - 1], env: gains[gains.length - 1] }
}

beforeEach(() => {
  ctx.currentTime = 10
  gains.length = 0
  sources.length = 0
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('AudioBufferSourceNode', FakeSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PadPlayer: trecho do efeito (Começo/Fim)', () => {
  it('sem corte: toca o arquivo inteiro, do começo ao fim', () => {
    const { source, env } = trigger({})
    expect(source.started).toEqual([10, 0, 8])
    expect(env.gain.calls.at(-1)).toEqual({ op: 'ramp', value: 0, time: 18 })
  })

  it('com corte: começa no Começo e para sozinho no Fim, com a rampa de 20 ms terminando nele', () => {
    const { source, env } = trigger({ trimIn: 1.5, trimOut: 4 })
    expect(source.started).toEqual([10, 1.5, 2.5])
    const [set, ramp] = env.gain.calls.slice(-2)
    expect(set).toMatchObject({ op: 'set', value: 1 })
    expect(set.time).toBeCloseTo(12.5 - MICRO_FADE)
    expect(ramp).toEqual({ op: 'ramp', value: 0, time: 12.5 })
  })

  it('repetindo: repete só o trecho (loopStart/loopEnd) e não tem hora para parar', () => {
    const { source, env } = trigger({ trimIn: 1.5, trimOut: 4, loop: true, mode: 'toggle' })
    expect(source).toMatchObject({ loop: true, loopStart: 1.5, loopEnd: 4 })
    expect(source.started).toEqual([10, 1.5])
    expect(env.gain.calls.some((c) => c.op === 'ramp' && c.value === 0)).toBe(false)
  })

  it('Fim além do arquivo para no fim do arquivo; sem Fim, repete do Começo até o fim do arquivo', () => {
    expect(trigger({ trimIn: 2, trimOut: 30 }).source.started).toEqual([10, 2, 6])
    expect(trigger({ trimIn: 2, loop: true, mode: 'toggle' }).source).toMatchObject({ loopStart: 2, loopEnd: 8 })
  })

  it('o progresso é relativo ao trecho (e recomeça a cada volta, repetindo)', () => {
    const { player } = trigger({ trimIn: 1.5, trimOut: 4 })
    ctx.currentTime = 11.25
    expect(player.progress('efeito')).toBeCloseTo(0.5)
    ctx.currentTime = 30
    expect(player.progress('efeito')).toBe(1)

    ctx.currentTime = 10
    const looping = trigger({ trimIn: 1, trimOut: 3, loop: true, mode: 'toggle' }).player
    ctx.currentTime = 13
    expect(looping.progress('efeito')).toBeCloseTo(0.5)
  })
})

/** AudioBuffer de mentira com amostras de verdade (1 canal, 100 amostras por segundo). */
class FakeAudioBuffer {
  readonly length: number
  readonly numberOfChannels: number
  readonly sampleRate: number
  private readonly channels: Float32Array[]
  constructor(options: { length: number; numberOfChannels: number; sampleRate: number }) {
    this.length = options.length
    this.numberOfChannels = options.numberOfChannels
    this.sampleRate = options.sampleRate
    this.channels = Array.from({ length: options.numberOfChannels }, () => new Float32Array(options.length))
  }
  get duration(): number {
    return this.length / this.sampleRate
  }
  getChannelData(channel: number): Float32Array {
    return this.channels[channel]
  }
}

describe('PadPlayer: emenda cruzada ao repetir', () => {
  /** Efeito de 8 s cujas amostras dizem a própria posição (amostra i = i). */
  function decoded(): AudioBuffer {
    const audio = new FakeAudioBuffer({ length: 800, numberOfChannels: 1, sampleRate: 100 })
    audio.getChannelData(0).forEach((_, i, samples) => (samples[i] = i))
    return audio as unknown as AudioBuffer
  }

  function triggerWithFade(fade: number, patch: Partial<Pad>, audio = decoded()) {
    const player = new PadPlayer(
      ctx as unknown as AudioContext,
      new FakeNode() as unknown as AudioNode,
      () => undefined,
      () => fade,
    )
    const pad = createPad('A', 0, { id: 'efeito', assetId: 'a1', loop: true, mode: 'toggle', ...patch })
    player.trigger(pad, audio)
    return { player, pad, audio, source: sources[sources.length - 1] }
  }

  beforeEach(() => {
    vi.stubGlobal('AudioBuffer', FakeAudioBuffer)
  })

  it('toca a cópia do trecho com o fim misturado ao começo; cada volta recomeça depois da emenda', () => {
    const { source } = triggerWithFade(1, { trimIn: 1, trimOut: 5 }) // trecho de 4 s, emenda de 1 s
    const copy = source.buffer as FakeAudioBuffer
    expect(copy.length).toBe(400)
    expect(source).toMatchObject({ loop: true, loopStart: 1, loopEnd: 4 })
    expect(source.started).toEqual([10, 0])
    const samples = copy.getChannelData(0)
    expect(samples[0]).toBe(100) // o trecho começa na amostra 100 do arquivo
    expect(samples[299]).toBe(399) // antes da emenda, intacto
    // A emenda começa quase só com o fim (400): o começo (100) pesa menos de 2%…
    expect(Math.abs(samples[300] - 400)).toBeLessThan(0.02 * (400 - 100))
    expect(samples[399]).toBeCloseTo(199, 6) // …e termina só com o começo: a volta (→ amostra 100 = 200) é contínua
    expect(samples[100]).toBe(200)
  })

  it('o mesmo trecho reaproveita a cópia; trecho mudado faz outra', () => {
    const audio = decoded()
    const first = triggerWithFade(1, { trimIn: 1, trimOut: 5 }, audio)
    first.player.trigger(first.pad, audio)
    first.player.trigger(first.pad, audio) // toggle: liga de novo
    expect(sources.at(-1)?.buffer).toBe(first.source.buffer)
    const other = triggerWithFade(1, { trimIn: 2, trimOut: 6 }, audio)
    expect(other.source.buffer).not.toBe(first.source.buffer)
  })

  it('emenda desligada (0 s): repete direto o trecho do arquivo, como antes', () => {
    const { source, audio } = triggerWithFade(0, { trimIn: 1, trimOut: 5 })
    expect(source.buffer).toBe(audio)
    expect(source).toMatchObject({ loop: true, loopStart: 1, loopEnd: 5 })
    expect(source.started).toEqual([10, 1])
  })

  it('o progresso da segunda volta em diante recomeça depois da emenda', () => {
    const { player } = triggerWithFade(1, { trimIn: 1, trimOut: 5 })
    ctx.currentTime = 12 // 2 s: metade da primeira volta
    expect(player.progress('efeito')).toBeCloseTo(0.5)
    ctx.currentTime = 14.5 // 4,5 s: a segunda volta começa em 1 s → 1,5 s de 4 s
    expect(player.progress('efeito')).toBeCloseTo(0.375)
  })

  /** A cópia que a voz repete de um som da biblioteca (estéreo, 48 kHz), com a emenda padrão dos ajustes. */
  function libraryLoop(id: SynthId): { take: FakeAudioBuffer; seam: number } {
    const audio = SYNTHS[id]()
    const decodedSound = new FakeAudioBuffer({ length: audio.channels[0].length, numberOfChannels: 2, sampleRate: audio.rate })
    audio.channels.forEach((samples, channel) => decodedSound.getChannelData(channel).set(samples))
    const { source } = triggerWithFade(DEFAULT_SETTINGS.loopCrossfade, {}, decodedSound as unknown as AudioBuffer)
    const take = source.buffer as FakeAudioBuffer
    return { take, seam: Math.round(source.loopStart * take.sampleRate) }
  }

  const db = (value: number): number => 20 * Math.log10(value)

  it('tom de 1 kHz repetindo com a emenda padrão: o pico fica em −18 dBFS (±0,1) em todo o trecho emendado', () => {
    const { take, seam } = libraryLoop('tom-1khz')
    expect(seam).toBe(48_000) // 1 s
    for (let channel = 0; channel < 2; channel++) {
      const samples = take.getChannelData(channel)
      // Ciclo a ciclo (48 amostras = 1 ms), da entrada da emenda até a volta.
      let lowest = Number.POSITIVE_INFINITY
      let highest = Number.NEGATIVE_INFINITY
      for (let start = take.length - seam; start < take.length; start += 48) {
        let peak = 0
        for (let i = start; i < start + 48; i++) peak = Math.max(peak, Math.abs(samples[i]))
        lowest = Math.min(lowest, db(peak))
        highest = Math.max(highest, db(peak))
      }
      expect(lowest).toBeGreaterThan(ALIGNMENT_DBFS - 0.1)
      expect(highest).toBeLessThan(ALIGNMENT_DBFS + 0.1)
    }
  })

  it('ruído rosa repetindo com a emenda padrão: o RMS da emenda fica a ±0,5 dB do resto da volta', () => {
    const { take, seam } = libraryLoop('ruido-rosa')
    const rms = (samples: Float32Array, from: number, to: number): number => {
      let sum = 0
      for (let i = from; i < to; i++) sum += samples[i] * samples[i]
      return Math.sqrt(sum / (to - from))
    }
    for (let channel = 0; channel < 2; channel++) {
      const samples = take.getChannelData(channel)
      // Cada volta toca da amostra `seam` até o fim: o resto e, no final, a emenda.
      const rest = rms(samples, seam, take.length - seam)
      const splice = rms(samples, take.length - seam, take.length)
      expect(Math.abs(db(splice / rest))).toBeLessThan(0.5)
    }
  })
})
