import { afterEach, describe, expect, it } from 'vitest'
import { WaveformBuilder, buildWaveform } from '../src/audio/waveformBuilder'
import { columnLevels } from '../src/components/waveform/draw'
import type { AssetRecord, AssetWaveform } from '../src/domain/types'
import {
  dbToWaveformByte,
  isSilentWaveform,
  sanitizeWaveform,
  waveformBins,
  waveformByteToDb,
} from '../src/domain/waveform'
import { toAssetMeta } from '../src/persistence/assetRepo'
import { clearBufferWaveforms, ensureBufferWaveform, useBufferWaveforms } from '../src/services/bufferWaveforms'

const RATE = 1000
/** 10 s a 1 kHz = 400 bins (o mínimo) de 25 quadros. */
const BIN = 25

/** Sinal de `seconds` segundos, montado por bin (cada bin é preenchido por `fill`). */
function signal(seconds: number, fill: (bin: number, n: number) => number, rate = RATE, bin = BIN): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => fill(Math.floor(i / bin), i % bin))
}

/** Pseudoaleatório com semente (o mesmo sinal em toda execução). */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function inChunks(channels: Float32Array[], size: number, rate = RATE): AssetWaveform {
  const builder = new WaveformBuilder(rate, channels.length, channels[0].length)
  for (let start = 0; start < channels[0].length; start += size) {
    builder.push(channels.map((data) => data.subarray(start, start + size)))
  }
  return builder.result()
}

describe('escala da forma de onda (dB num byte)', () => {
  it('0 = −60 dBFS ou menos (e silêncio), 255 = 0 dBFS; acima de 0 dBFS fica em 255', () => {
    expect(dbToWaveformByte(0)).toBe(255)
    expect(dbToWaveformByte(-30)).toBe(128)
    expect(dbToWaveformByte(-40)).toBe(85)
    expect(dbToWaveformByte(-6.0206)).toBe(229)
    expect(dbToWaveformByte(-60)).toBe(0)
    expect(dbToWaveformByte(-90)).toBe(0)
    expect(dbToWaveformByte(Number.NEGATIVE_INFINITY)).toBe(0)
    expect(dbToWaveformByte(Number.NaN)).toBe(0)
    expect(dbToWaveformByte(6)).toBe(255)
  })

  it('volta ao dB com ≈ 0,24 dB por passo', () => {
    expect(waveformByteToDb(255)).toBe(0)
    expect(waveformByteToDb(0)).toBe(-60)
    expect(waveformByteToDb(1) - waveformByteToDb(0)).toBeCloseTo(60 / 255, 9)
  })
})

describe('construtor da forma de onda', () => {
  it('pico = maior |amostra| do bin; RMS = média dos quadrados', () => {
    const data = signal(10, (bin, n) => {
      if (bin === 0) return 0.5 // constante
      if (bin === 1) return n % 2 === 0 ? 0.25 : -0.25 // alternando
      if (bin === 2) return n === 7 ? -1 : 0 // um estalo só
      return 0
    })
    const { peak, rms } = buildWaveform([data], RATE)
    expect([peak[0], rms[0]]).toEqual([229, 229])
    expect([peak[1], rms[1]]).toEqual([dbToWaveformByte(20 * Math.log10(0.25)), dbToWaveformByte(20 * Math.log10(0.25))])
    expect(peak[2]).toBe(255)
    expect(rms[2]).toBe(dbToWaveformByte(10 * Math.log10(1 / BIN)))
    expect(peak[3]).toBe(0)
  })

  it('canais juntos (mono): pico é o maior entre os canais; RMS é a média dos quadrados de todos', () => {
    const left = signal(10, (bin) => (bin === 0 ? 0.5 : 0))
    const right = signal(10, (bin) => (bin === 1 ? -0.8 : 0))
    const { peak, rms } = buildWaveform([left, right], RATE)
    expect(peak[0]).toBe(dbToWaveformByte(20 * Math.log10(0.5)))
    expect(rms[0]).toBe(dbToWaveformByte(10 * Math.log10(0.25 / 2)))
    expect(peak[1]).toBe(dbToWaveformByte(20 * Math.log10(0.8)))
    expect(rms[1]).toBe(dbToWaveformByte(10 * Math.log10(0.64 / 2)))
  })

  it('silêncio (ou abaixo de −60 dBFS) fica em 0; uma introdução a −40 dB não some', () => {
    const silent = buildWaveform([new Float32Array(10 * RATE), new Float32Array(10 * RATE)], RATE)
    expect(silent.peak.every((v) => v === 0) && silent.rms.every((v) => v === 0)).toBe(true)
    expect(isSilentWaveform(silent)).toBe(true)
    expect(isSilentWaveform(buildWaveform([signal(10, () => 0.0005)], RATE))).toBe(true) // −66 dBFS
    const intro = buildWaveform([signal(10, (bin) => (bin < 100 ? 0.01 : 0.9))], RATE)
    expect(intro.peak[0]).toBe(85)
    expect(isSilentWaveform(intro)).toBe(false)
  })

  it('resolução: ~50 ms por bin, entre 400 e 12 000 bins; guarda a duração (bin ↔ tempo)', () => {
    const bins = (seconds: number): number => buildWaveform([new Float32Array(seconds * 100)], 100).peak.length
    expect(bins(10)).toBe(400) // efeito curto: o mínimo
    expect(bins(60)).toBe(1200) // 50 ms
    expect(bins(900)).toBe(12_000) // 15 min: o máximo (≈ 75 ms por bin)
    expect(buildWaveform([new Float32Array(6000)], 100)).toMatchObject({ duration: 60 })
    expect(waveformBins(0)).toBe(400)
    expect(waveformBins(Number.NaN)).toBe(400)
    expect(waveformBins(5 * 3600)).toBe(12_000)
  })

  it('o resultado não depende do tamanho dos trechos recebidos', () => {
    const random = seeded(42)
    // 7,3 s: os bins têm 18,25 quadros, então as bordas caem no meio dos trechos.
    const left = Float32Array.from({ length: 7300 }, () => (random() * 2 - 1) * random())
    const right = Float32Array.from({ length: 7300 }, () => (random() * 2 - 1) * 0.3)
    const whole = buildWaveform([left, right], RATE)
    for (const size of [1, 7, 333, 4096]) expect(inChunks([left, right], size)).toEqual(whole)
  })

  it('áudio com menos quadros que bins: bins vazios ficam em 0, sem erro', () => {
    const tiny = buildWaveform([Float32Array.from({ length: 100 }, () => 0.5)], RATE)
    expect(tiny.peak).toHaveLength(400)
    expect(tiny.peak.filter((v) => v === 229)).toHaveLength(100)
  })
})

const VALID: AssetWaveform = { duration: 60, peak: new Uint8Array(1200).fill(200), rms: new Uint8Array(1200).fill(150) }

function assetRecord(waveform: unknown): AssetRecord {
  return {
    id: 'a1',
    projectId: 'p1',
    name: 'a1.mp3',
    mimeType: 'audio/mpeg',
    size: 1,
    duration: 60,
    createdAt: 1,
    loudness: null,
    waveform: waveform as AssetWaveform,
    blob: new Blob([new Uint8Array([1])]),
  }
}

describe('forma de onda vinda do banco (toAssetMeta)', () => {
  it('válida passa como está', () => {
    expect(sanitizeWaveform(VALID)).toEqual(VALID)
    expect(toAssetMeta(assetRecord(VALID)).waveform).toEqual(VALID)
  })

  it('tipo ou tamanho errado vira "não calculada" (null)', () => {
    const wrong: unknown[] = [
      undefined,
      null,
      'onda',
      { ...VALID, peak: [...VALID.peak] },
      { ...VALID, rms: new Float32Array(1200) },
      { ...VALID, rms: new Uint8Array(1199) },
      { duration: 60, peak: new Uint8Array(399), rms: new Uint8Array(399) },
      { duration: 60, peak: new Uint8Array(12_001), rms: new Uint8Array(12_001) },
      { ...VALID, duration: 0 },
      { ...VALID, duration: -5 },
      { ...VALID, duration: Number.NaN },
      { ...VALID, duration: '60' },
    ]
    for (const raw of wrong) expect(toAssetMeta(assetRecord(raw)).waveform).toBeNull()
  })
})

describe('escala de exibição (colunas do canvas)', () => {
  const flat = (peakDb: number, rmsDb: number, bins = 400): AssetWaveform => ({
    duration: 10,
    peak: new Uint8Array(bins).fill(dbToWaveformByte(peakDb)),
    rms: new Uint8Array(bins).fill(dbToWaveformByte(rmsDb)),
  })

  it('introdução baixa aparece; faixa alta mostra o corpo do RMS longe do topo', () => {
    expect(columnLevels(flat(-40, -50), 10, 100).peak[0]).toBeCloseTo(0.111, 2) // −40 dB: 11% da altura
    const loud = columnLevels(flat(-0.3, -8), 10, 100)
    const verse = columnLevels(flat(-0.3, -14), 10, 100)
    expect(loud.peak[0]).toBeGreaterThan(0.98)
    expect(loud.rms[0]).toBeCloseTo(0.75, 1)
    expect(loud.rms[0] - verse.rms[0]).toBeGreaterThan(0.12) // −8 dB × −14 dB: diferença visível
  })

  it('vários bins numa coluna: maior pico e média de energia; além do áudio, nada', () => {
    const half: AssetWaveform = { duration: 10, peak: new Uint8Array(400), rms: new Uint8Array(400) }
    for (let i = 0; i < 400; i += 2) {
      half.peak[i] = 255
      half.rms[i] = dbToWaveformByte(-6)
    }
    const levels = columnLevels(half, 20, 200) // linha do tempo com o dobro do áudio
    expect(levels.peak[0]).toBe(1)
    expect(levels.rms[0]).toBeCloseTo(((-6 - 10 * Math.log10(2) + 60) / 60) ** 2, 2)
    expect(levels.peak[150]).toBe(0)
  })
})

/** AudioBuffer de mentira: o bastante para a forma de onda dos efeitos. */
function fakeBuffer(channels: Float32Array[], sampleRate = RATE): AudioBuffer {
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length: channels[0].length,
    duration: channels[0].length / sampleRate,
    getChannelData: (c: number) => channels[c],
  } as unknown as AudioBuffer
}

describe('efeitos: forma de onda do AudioBuffer (cache na memória)', () => {
  afterEach(() => clearBufferWaveforms())

  it('calcula em partes, cedendo a vez à interface, com o mesmo resultado do áudio inteiro', async () => {
    const random = seeded(7)
    const channels = [0, 1].map(() => Float32Array.from({ length: 300_000 }, () => random() * 2 - 1))
    const task = ensureBufferWaveform('sino', fakeBuffer(channels))
    expect(ensureBufferWaveform('sino', fakeBuffer(channels))).toBe(task) // o mesmo cálculo
    expect(useBufferWaveforms.getState().byAsset.sino).toBeUndefined() // ainda não: cedeu a vez
    await task
    expect(useBufferWaveforms.getState().byAsset.sino).toEqual(buildWaveform(channels, RATE))
  })

  it('trocar de evento esvazia o cache e descarta o cálculo em andamento', async () => {
    const channels = [new Float32Array(300_000).fill(0.5)]
    await ensureBufferWaveform('a', fakeBuffer(channels))
    const pending = ensureBufferWaveform('b', fakeBuffer(channels))
    clearBufferWaveforms()
    await pending
    expect(useBufferWaveforms.getState().byAsset).toEqual({})
  })
})
