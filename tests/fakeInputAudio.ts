import { afterEach, beforeEach, vi } from 'vitest'
import { InputMixer, type InputMixerHooks } from '../src/audio/InputMixer'
import { CUT_RAMP } from '../src/audio/constants'
import type { InputChannelConfig, InputDevice } from '../src/audio/types'

// Web Audio de mentira (os testes rodam no Node): conexões, rampas e streams com trilhas.

export class FakeParam {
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

export class FakeNode {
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

export class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
  }
}

export class FakeAnalyser extends FakeNode {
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

export class FakeSource extends FakeNode {
  readonly stream: FakeStream
  constructor(_ctx: unknown, options: { mediaStream: FakeStream }) {
    super()
    this.stream = options.mediaStream
  }
}

export class FakeTrack extends EventTarget {
  stopped = false
  stop(): void {
    this.stopped = true
  }
}

export class FakeStream {
  readonly tracks = [new FakeTrack()]
  getTracks(): FakeTrack[] {
    return this.tracks
  }
}

/** Põe os falsos de Web Audio no lugar dos globais, em cada teste do arquivo que chama. */
export function installAudioFakes(): void {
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
}

/** Passa o tempo da rampa do Cortar: só então nós e trilhas são soltos. */
export const afterRamp = () => vi.advanceTimersByTime(CUT_RAMP * 1000 + 50)

export const dev = (deviceId: string, label = deviceId): InputDevice => ({ deviceId, label, groupId: `g-${deviceId}`, named: true })
export const flush = () => new Promise<void>((r) => setTimeout(r, 0))

export function setup(devices: InputDevice[] = [dev('mic'), dev('usb')], labelsAvailable = true) {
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

export const cfg = (id: string, deviceId: string, channel: 0 | 1 = 0, volume = 1): InputChannelConfig => ({
  id,
  deviceId,
  groupId: '',
  deviceLabel: deviceId,
  channel,
  name: id,
  volume,
})
