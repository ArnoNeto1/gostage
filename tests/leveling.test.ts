import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'
import { LEVELING } from '../src/audio/constants'
import { CuePlayer } from '../src/audio/CuePlayer'
import { levelingGainDb } from '../src/audio/decisions'
import { dbToLin } from '../src/audio/metering'
import { createCue } from '../src/domain/defaults'

describe('regra do ajuste (alvo −16 LUFS)', () => {
  it('leva a faixa ao alvo: −9,8 LUFS → −6,2 dB; −20 LUFS com folga no pico → +4 dB', () => {
    expect(levelingGainDb({ status: 'measured', lufs: -9.8, peak: -0.3 })).toBeCloseTo(-6.2, 9)
    expect(levelingGainDb({ status: 'measured', lufs: -20, peak: -12 })).toBeCloseTo(4, 9)
  })

  it('limitado a −12…+12 dB', () => {
    expect(levelingGainDb({ status: 'measured', lufs: -40, peak: -30 })).toBe(12)
    expect(levelingGainDb({ status: 'measured', lufs: 2, peak: -0.1 })).toBe(-12)
  })

  it('teto pelo pico só limita o reforço: sobe até o pico encostar em −1 dBFS, nunca desce por causa dele', () => {
    expect(levelingGainDb({ status: 'measured', lufs: -24, peak: -3 })).toBeCloseTo(2, 9) // queria +8
    expect(levelingGainDb({ status: 'measured', lufs: -17, peak: -0.2 })).toBe(0) // queria +1: não sobe, mas não desce
    expect(levelingGainDb({ status: 'measured', lufs: -30, peak: 20 })).toBe(0) // arquivo estranho: não sobe
    expect(levelingGainDb({ status: 'measured', lufs: -10, peak: 3 })).toBeCloseTo(-6, 9) // alta: desce inteira
  })

  it('não medido, silencioso ou longo demais: 0 dB (toca como está)', () => {
    expect(levelingGainDb(null)).toBe(0)
    expect(levelingGainDb(undefined)).toBe(0)
    expect(levelingGainDb({ status: 'silent' })).toBe(0)
    expect(levelingGainDb({ status: 'tooLong' })).toBe(0)
  })
})

describe('AssetRegistry: ganho de nivelamento de cada áudio', () => {
  it('ligado: medido recebe o ajuste e não medido fica em 1; desligado: tudo em 1', () => {
    const registry = new AssetRegistry()
    registry.setLoudness('alto', { status: 'measured', lufs: -10, peak: -0.5 })
    expect(registry.levelingGain('alto')).toBeCloseTo(dbToLin(-6), 12)
    expect(registry.levelingGain('novo')).toBe(1)
    expect(registry.setLeveling(false)).toBe(true)
    expect(registry.setLeveling(false)).toBe(false)
    expect(registry.levelingGain('alto')).toBe(1)
    registry.setLeveling(true)
    registry.clear()
    expect(registry.levelingGain('alto')).toBe(1)
  })
})

// Web Audio de mentira (os testes rodam no Node): o bastante para tocar uma faixa no CuePlayer.

class FakeParam {
  value: number
  /** Última rampa agendada (alvo e fim, no relógio do contexto). */
  ramp: { target: number; end: number } | null = null
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(): void {
    this.ramp = null
  }
  setValueAtTime(value: number): void {
    this.value = value
  }
  linearRampToValueAtTime(target: number, end: number): void {
    this.ramp = { target, end }
  }
}

class FakeNode {
  readonly connections: unknown[] = []
  connect(target: unknown): void {
    this.connections.push(target)
  }
  disconnect(): void {}
}

const gains: FakeGain[] = []

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
    gains.push(this)
  }
}

/** Filtro do equalizador da faixa (fica entre o volume e o barramento de músicas). */
class FakeBiquad extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 0)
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
  currentTime = 0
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

function setup() {
  const ctx = { currentTime: 10, state: 'running', createMediaElementSource: () => new FakeNode() }
  const output = new FakeNode()
  const registry = new AssetRegistry()
  registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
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
  /** O GainNode de volume das faixas: o que liga no equalizador da faixa (e dele ao barramento de músicas). */
  const volumeGain = (): FakeParam => {
    const node = gains.find((g) => g.connections.some((target) => target instanceof FakeBiquad))
    if (!node) throw new Error('nenhuma faixa tocando')
    return node.gain
  }
  return { ctx, player, registry, volumeGain }
}

const LOUD = { status: 'measured', lufs: -10, peak: -1 } as const // → −6 dB

beforeEach(() => {
  gains.length = 0
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeBiquad)
  vi.stubGlobal('Audio', FakeAudio)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('faixa do roteiro: nivelamento no GainNode de volume', () => {
  it('ganho = volume da faixa × nivelamento; o fader continua mostrando só o volume do operador', () => {
    const { player, registry, volumeGain } = setup()
    registry.setLoudness('a1', LOUD)
    player.play(createCue({ id: 'c1', name: 'Hino', assetId: 'a1', volume: 0.8 }))
    expect(volumeGain().value).toBeCloseTo(0.8 * dbToLin(-6), 12)
    expect(player.infos()[0].volume).toBe(0.8)
  })

  it('faixa ainda não medida toca sem ajuste', () => {
    const { player, volumeGain } = setup()
    player.play(createCue({ id: 'c1', name: 'Hino', assetId: 'a1', volume: 0.8 }))
    expect(volumeGain().value).toBe(0.8)
  })

  it('desligar com a faixa tocando: rampa longa até o volume puro, sem salto; ligar de novo volta ao ajuste', async () => {
    const { ctx, player, registry, volumeGain } = setup()
    registry.setLoudness('a1', LOUD)
    player.play(createCue({ id: 'c1', name: 'Hino', assetId: 'a1', volume: 0.8 }))
    await flush()
    const before = volumeGain().value
    registry.setLeveling(false)
    player.refreshLeveling()
    expect(volumeGain().ramp).toEqual({ target: 0.8, end: ctx.currentTime + LEVELING.rampSeconds })
    expect(volumeGain().value).toBe(before) // parte do valor atual: nada de salto
    registry.setLeveling(true)
    player.refreshLeveling()
    expect(volumeGain().ramp?.target).toBeCloseTo(0.8 * dbToLin(-6), 12)
  })

  it('mexer no fader com nivelamento ligado: o alvo leva o ajuste junto', async () => {
    const { player, registry, volumeGain } = setup()
    registry.setLoudness('a1', LOUD)
    const id = player.play(createCue({ id: 'c1', name: 'Hino', assetId: 'a1', volume: 0.8 }))
    await flush()
    player.get(id ?? '')?.setVolume(1.2)
    expect(volumeGain().ramp?.target).toBeCloseTo(1.2 * dbToLin(-6), 12)
    expect(player.infos()[0].volume).toBe(1.2)
  })

  it('faixa pré-armada: a medição que chegou depois de armar vale no TOCAR', () => {
    const { player, registry, volumeGain } = setup()
    const cue = createCue({ id: 'c1', name: 'Hino', assetId: 'a1', volume: 1 })
    player.arm(cue)
    expect(volumeGain().value).toBe(1)
    registry.setLoudness('a1', LOUD)
    player.play(cue)
    expect(volumeGain().value).toBeCloseTo(dbToLin(-6), 12)
  })
})
