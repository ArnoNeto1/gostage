import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { DEFAULT_SETTINGS } from '../src/domain/defaults'
import type { EngineSnapshot } from '../src/audio/types'
import { FakeParam } from './support/cuePlayerRig'

// O motor com o ducking automático (voz) junto do manual: a rampa do duckGain segue o efetivo.

interface Parts {
  ctx: { currentTime: number } | null
  chain: { duckGain: { gain: FakeParam }; masterGain: { gain: FakeParam }; eq: { set(): void } } | null
}

let engine: AudioEngine
let parts: Parts
let duck: FakeParam

beforeEach(() => {
  engine = AudioEngine.get()
  engine.applySettings({ ...DEFAULT_SETTINGS, duckLevel: 0.25, duckAttack: 0.4, duckRelease: 1.2 })
  parts = engine as unknown as Parts
  duck = new FakeParam(1)
  parts.ctx = { currentTime: 10 }
  parts.chain = { duckGain: { gain: duck }, masterGain: { gain: new FakeParam(1) }, eq: { set: () => undefined } }
})

afterEach(() => {
  parts.ctx = null
  parts.chain = null
  AudioEngine.disposeInstance()
})

const snapshot = (): EngineSnapshot => (engine as unknown as { buildSnapshot(): EngineSnapshot }).buildSnapshot()

describe('AudioEngine: ducking pela voz', () => {
  it('motor: setAutoDuck(true) leva o duckGain ao duckLevel em duckAttack; false volta a 1 em duckRelease; snapshot.duckAuto', () => {
    engine.setAutoDuck(true)
    expect(duck.ramps).toEqual([{ value: 0.25, time: 10.4 }])
    expect(snapshot()).toMatchObject({ duckActive: true, duckAuto: true })
    expect(engine.isDucked).toBe(true)
    parts.ctx = { currentTime: 20 }
    engine.setAutoDuck(false)
    expect(duck.ramps[1]).toEqual({ value: 1, time: 21.2 })
    expect(snapshot()).toMatchObject({ duckActive: false, duckAuto: false })
  })

  it('com a voz abaixando, o botão sobe a música; voz parando não mexe de novo', () => {
    engine.setAutoDuck(true)
    engine.toggleDuck()
    expect(duck.ramps[1]).toEqual({ value: 1, time: 11.2 })
    expect(snapshot()).toMatchObject({ duckActive: false, duckAuto: false })
    engine.setAutoDuck(false)
    expect(duck.ramps).toHaveLength(2)
  })

  it('manual ligado: a voz não gera rampa; o efetivo só muda uma vez', () => {
    engine.setDuck(true)
    engine.setAutoDuck(true)
    engine.setAutoDuck(false)
    expect(duck.ramps).toEqual([{ value: 0.25, time: 10.4 }])
    expect(snapshot()).toMatchObject({ duckActive: true, duckAuto: false })
  })

  it('segurar com a voz abaixando: apertar e soltar não geram rampa; fica abaixado pela voz', () => {
    engine.setAutoDuck(true)
    engine.setDuck(true)
    engine.setDuck(false)
    expect(duck.ramps).toEqual([{ value: 0.25, time: 10.4 }])
    expect(snapshot()).toMatchObject({ duckActive: true, duckAuto: true })
  })

  it('mudar o duckLevel com a música abaixada pela voz acompanha o nível novo', () => {
    engine.setAutoDuck(true)
    engine.applySettings({ ...DEFAULT_SETTINGS, duckLevel: 0.5, duckAttack: 0.4, duckRelease: 1.2 })
    expect(duck.ramps[1].value).toBe(0.5)
  })

  it('manual ligado e voz: desligar o manual sobe na hora e mostra segurado (duckHeld)', () => {
    engine.setDuck(true)
    engine.setAutoDuck(true)
    engine.toggleDuck()
    expect(duck.ramps[1]).toEqual({ value: 1, time: 11.2 })
    expect(snapshot()).toMatchObject({ duckActive: false, duckAuto: false, duckHeld: true })
  })

  it('segurado e a voz para: avisa a tela (duckHeld volta a false) sem rampa', async () => {
    engine.setAutoDuck(true)
    engine.toggleDuck()
    await Promise.resolve()
    const seen: boolean[] = []
    const unsubscribe = engine.subscribe((s) => seen.push(s.duckHeld))
    engine.setAutoDuck(false)
    await Promise.resolve()
    unsubscribe()
    expect(seen).toEqual([true, false])
    expect(duck.ramps).toHaveLength(2)
  })
})
