import { describe, expect, it } from 'vitest'
import { phraseExit } from '../src/audio/transition/phrases'
import type { AssetWaveform } from '../src/domain/types'
import { gridRhythm, waveformOf } from './rhythmFixtures'

// 120 BPM em 4/4: compasso de 2 s, tempos fortes em 0, 2, 4...; o compasso 33 começa em 64 s.
const rhythm = gridRhythm({ bpm: 120, beatsPerBar: 4, from: 0, to: 120 })

describe('phraseExit', () => {
  it('escolhe o tempo forte com virada de energia no compasso 33', () => {
    const wf = waveformOf(120, [{ to: 64, db: -30 }, { to: 120, db: -12 }])
    expect(phraseExit(rhythm, wf, 40, 100, 50, 2)).toBeCloseTo(64, 3)
  })
  it('sem virada, cai no múltiplo de 4 compassos mais perto do alvo', () => {
    const wf = waveformOf(120, [{ to: 120, db: -12 }])
    // sem múltiplo de 8 na janela (o bônus de 3 sozinho já passaria da nota mínima)
    expect(phraseExit(rhythm, wf, 50, 62, 51, 2)).toBeCloseTo(56, 3)
    expect(phraseExit(rhythm, wf, 50, 62, 59, 2)).toBeCloseTo(56, 3)
  })
  it('conta os compassos do começo da música, não de um tempo forte espúrio no silêncio', () => {
    const downbeats = [0, ...Array.from({ length: 60 }, (_, k) => 1 + 2 * k)]
    const spurious = { ...rhythm, downbeats: Float32Array.from(downbeats) }
    const wf = waveformOf(120, [{ to: 1, db: -70 }, { to: 120, db: -12 }])
    // 1 + 16k: 17, 33, 49...; os múltiplos de 8 contados de 0,0 seriam 16, 32...
    expect(phraseExit(spurious, wf, 30, 36, 31, 2)).toBeCloseTo(33, 3)
  })
  it('sem tempo forte na janela dá null', () => {
    const wf = waveformOf(120, [{ to: 120, db: -12 }])
    expect(phraseExit(rhythm, wf, 200, 300, 250, 2)).toBeNull()
  })
  it('sem múltiplo de 4 na janela, o tempo forte mais perto do alvo', () => {
    const wf = waveformOf(120, [{ to: 120, db: -12 }])
    expect(phraseExit(rhythm, wf, 49, 53, 52.2, 2)).toBeCloseTo(52, 3)
  })
  it('forma de onda vazia ou toda zero não quebra', () => {
    const empty: AssetWaveform = { duration: 0, peak: new Uint8Array(0), rms: new Uint8Array(0) }
    const zeros: AssetWaveform = { duration: 120, peak: new Uint8Array(2400), rms: new Uint8Array(2400) }
    for (const wf of [empty, zeros]) {
      const exit = phraseExit(rhythm, wf, 40, 100, 50, 2)
      expect(exit).not.toBeNull()
      expect(Number.isFinite(exit)).toBe(true)
    }
    expect(Number.isFinite(phraseExit(rhythm, zeros, 40, 100, 50, 0))).toBe(true)
  })
})
