import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CHUNK_BORDER,
  CHUNK_FRAMES,
  aggregateChunks,
  chunkStarts,
  packChunks,
} from '../src/audio/rhythm/beatChunks'

const lerJson = (nome: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/beat-this/${nome}`, import.meta.url), 'utf8'))

describe('trechos do modelo', () => {
  it('trechos como o oficial', () => {
    const { casos } = lerJson('trechos.json') as { casos: { frames: number; starts: number[] }[] }
    for (const c of casos) expect(chunkStarts(c.frames), `frames ${c.frames}`).toEqual(c.starts)
  })

  it('empacota com zeros e borda', () => {
    const frames = 100
    const spect = new Float32Array(frames * 128).fill(1)
    const out = new Float32Array(CHUNK_FRAMES * 128).fill(9)
    packChunks(spect, frames, chunkStarts(frames), out)
    const quadro = (t: number) => out[t * 128]
    for (let t = 0; t < 6; t++) expect(quadro(t)).toBe(0)
    for (let t = 6; t < 106; t++) expect(quadro(t)).toBe(1)
    for (let t = 106; t < CHUNK_FRAMES; t++) expect(quadro(t)).toBe(0)
    expect(out[CHUNK_FRAMES * 128 - 1]).toBe(0)
  })

  it('agregado como o oficial', () => {
    const f = lerJson('agregado.json') as {
      frames: number
      starts: number[]
      beat: number[]
      downbeat: number[]
    }
    expect(chunkStarts(f.frames)).toEqual(f.starts)
    const n = f.starts.length
    const beat = new Float32Array(n * CHUNK_FRAMES)
    for (let c = 0; c < n; c++)
      for (let t = 0; t < CHUNK_FRAMES; t++) beat[c * CHUNK_FRAMES + t] = Math.fround(c * 10 + t / 1000)
    const down = beat.map((v) => -v)
    const r = aggregateChunks(beat, down, f.starts, f.frames)
    expect(r.beat.length).toBe(f.frames)
    for (let i = 0; i < f.frames; i++) {
      expect(Math.abs(r.beat[i] - f.beat[i])).toBeLessThanOrEqual(1e-4)
      expect(Math.abs(r.downbeat[i] - f.downbeat[i])).toBeLessThanOrEqual(1e-4)
    }
    expect(CHUNK_BORDER).toBe(6)
  })
})
