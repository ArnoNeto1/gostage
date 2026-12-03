import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMasterChain } from '../src/audio/masterChain'

// Web Audio de mentira (os testes rodam no Node): só as conexões entre os nós da cadeia master.

class FakeParam {
  value: number
  constructor(value: number) {
    this.value = value
  }
}

class FakeNode {
  readonly connections: unknown[] = []
  disconnected = false
  connect(target: unknown): void {
    this.connections.push(target)
  }
  disconnect(): void {
    this.disconnected = true
  }
}

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
  }
}

class FakeBiquad extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 0)
  }
}

class FakeCompressor extends FakeNode {
  reduction = 0
}

class FakeAnalyser extends FakeNode {
  getFloatTimeDomainData(): void {}
}

beforeEach(() => {
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeBiquad)
  vi.stubGlobal('DynamicsCompressorNode', FakeCompressor)
  vi.stubGlobal('WaveShaperNode', FakeNode)
  vi.stubGlobal('ChannelSplitterNode', FakeNode)
  vi.stubGlobal('AnalyserNode', FakeAnalyser)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup() {
  const ctx = { destination: new FakeNode() } as unknown as AudioContext
  return createMasterChain(ctx, 1, { low: 0, mid: 0, high: 0 })
}

describe('createMasterChain: barramento das entradas', () => {
  it('inputBus vai direto ao masterGain e não passa pelo duckGain', () => {
    const chain = setup()
    const bus = chain.inputBus as unknown as FakeNode
    expect(bus.connections).toEqual([chain.masterGain])
    expect(bus.connections).not.toContain(chain.duckGain)
  })

  it('dispose desconecta o inputBus', () => {
    const chain = setup()
    chain.dispose()
    expect((chain.inputBus as unknown as FakeNode).disconnected).toBe(true)
  })
})
