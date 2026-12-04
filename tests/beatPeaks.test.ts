import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { beatStrength, deduplicatePeaks, pickBeats } from '../src/audio/rhythm/beatPeaks'

interface Caso {
  nome: string
  beat: number[]
  downbeat: number[]
  beats: number[]
  downbeats: number[]
}

describe('escolha das batidas', () => {
  it('picos como o oficial', () => {
    const { casos } = JSON.parse(
      readFileSync(new URL('./fixtures/beat-this/picos.json', import.meta.url), 'utf8'),
    ) as { casos: Caso[] }
    expect(casos.length).toBe(3)
    for (const c of casos) {
      const r = pickBeats(Float32Array.from(c.beat), Float32Array.from(c.downbeat))
      expect(r.beats.length, c.nome).toBe(c.beats.length)
      expect(r.downbeats.length, c.nome).toBe(c.downbeats.length)
      r.beats.forEach((t, i) => expect(Math.abs(t - c.beats[i])).toBeLessThanOrEqual(1e-9))
      r.downbeats.forEach((t, i) => expect(Math.abs(t - c.downbeats[i])).toBeLessThanOrEqual(1e-9))
    }
  })

  it('junta quadros vizinhos pela média corrente', () => {
    expect(deduplicatePeaks([])).toEqual([])
    expect(deduplicatePeaks([10, 11, 30])).toEqual([10.5, 30])
    // quirk: 7 - 5.5 > 1, então o 7 vira outro pico
    expect(deduplicatePeaks([5, 6, 7])).toEqual([5.5, 7])
  })

  it('força da batida', () => {
    const beat = new Float32Array([0, 20, -20, 0])
    expect(Array.from(beatStrength(beat, [0, 1 / 50]))).toEqual([128, 255])
    // quadro fracionário (0.5 -> entre 0 e 1): o maior dos dois logits
    expect(beatStrength(beat, [0.5 / 50])[0]).toBe(255)
    expect(beatStrength(beat, [2 / 50])[0]).toBe(0)
  })
})
