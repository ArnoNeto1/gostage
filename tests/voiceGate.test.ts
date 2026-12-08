import { describe, expect, it } from 'vitest'
import { DEFAULT_VOICE_DUCK, VoiceGate, normalizeVoiceDuck } from '../src/audio/voiceGate'

const cfg = { enabled: true, thresholdDb: -40, holdSeconds: 1.5 }

describe('VoiceGate', () => {
  it('acima do limite por 150 ms liga; por 140 ms não liga', () => {
    const a = new VoiceGate()
    expect(a.update(-20, 0, cfg)).toBe(false)
    expect(a.update(-20, 140, cfg)).toBe(false)
    expect(a.update(-20, 150, cfg)).toBe(true)
    const b = new VoiceGate()
    b.update(-20, 0, cfg)
    expect(b.update(-60, 140, cfg)).toBe(false)
    expect(b.update(-20, 200, cfg)).toBe(false)
  })

  it('abaixo do limite liga de novo só depois de 1,5 s seguidos de silêncio; uma palavra no meio recomeça a conta', () => {
    const g = new VoiceGate()
    g.update(-20, 0, cfg)
    expect(g.update(-20, 200, cfg)).toBe(true)
    expect(g.update(-70, 300, cfg)).toBe(true)
    expect(g.update(-20, 1300, cfg)).toBe(true) // palavra no meio
    expect(g.update(-70, 1400, cfg)).toBe(true)
    expect(g.update(-70, 2899, cfg)).toBe(true)
    expect(g.update(-70, 2900, cfg)).toBe(false)
  })

  it('reset desliga', () => {
    const g = new VoiceGate()
    g.update(-20, 0, cfg)
    g.update(-20, 200, cfg)
    g.reset()
    expect(g.update(-20, 300, cfg)).toBe(false)
  })
})

describe('normalizeVoiceDuck', () => {
  it('limita: -80 → -60, 0 → -10, hold 9 → 5, hold 0,7 → 0,5; lixo → padrão', () => {
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: -80, holdSeconds: 1 }).thresholdDb).toBe(-60)
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: 0, holdSeconds: 1 }).thresholdDb).toBe(-10)
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: -40, holdSeconds: 9 }).holdSeconds).toBe(5)
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: -40, holdSeconds: 0.7 }).holdSeconds).toBe(0.5)
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: -40, holdSeconds: 1.3 }).holdSeconds).toBe(1.5)
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: -40.4, holdSeconds: 1 }).thresholdDb).toBe(-40)
    expect(normalizeVoiceDuck({ enabled: true, thresholdDb: -40, holdSeconds: 0.3 }).holdSeconds).toBe(0.5)
    expect(normalizeVoiceDuck('lixo')).toEqual(DEFAULT_VOICE_DUCK)
    expect(normalizeVoiceDuck(null)).toEqual(DEFAULT_VOICE_DUCK)
    expect(normalizeVoiceDuck({ enabled: 'sim', thresholdDb: NaN, holdSeconds: 'x' })).toEqual(DEFAULT_VOICE_DUCK)
  })
})
