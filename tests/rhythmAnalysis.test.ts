import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MEASURE_MAX_BYTES, MEASURE_MAX_SECONDS } from '../src/audio/constants'
import { CHUNK_FRAMES, chunkStarts } from '../src/audio/rhythm/beatChunks'
import { MEL, logMelSpectrogram, spectrogramFrames } from '../src/audio/rhythm/melSpectrogram'
import { MAX_RHYTHM_SECONDS, analyzeRhythm, rhythmFromSamples } from '../src/audio/rhythm/rhythmAnalysis'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import type { AssetRhythm } from '../src/domain/types'
import type { BeatModelRunner } from '../src/services/beatModelHost'

const SKIPPED: AssetRhythm = { status: 'skipped', version: RHYTHM_VERSION }
const signal = (): AbortSignal => new AbortController().signal

/** `seconds` s de áudio mono a 22 050 Hz: silêncio ou um tom de 440 Hz (espectrograma diferente de zero). */
const silence = (seconds: number): Float32Array => new Float32Array(Math.round(seconds * MEL.sampleRate))
const tone = (seconds: number, amplitude = 0.5): Float32Array =>
  Float32Array.from({ length: Math.round(seconds * MEL.sampleRate) }, (_, i) => amplitude * Math.sin((2 * Math.PI * 440 * i) / MEL.sampleRate))

/** Logit alto (batida certa) e baixo (nada) no modelo de mentira. */
const HIGH = 8
const LOW = -8

/**
 * Modelo de mentira, com os trechos da peça (`starts`): batida a cada 25 quadros (0,5 s) a partir do
 * quadro 50 e tempo forte a cada 4 batidas, nos quadros da peça. Anota cada pedido (trechos e a
 * entrada que o `fill` gravou numa visão do tamanho que o app entrega).
 */
function gridModel(starts: readonly number[]) {
  const calls: { chunks: number; input: Float32Array }[] = []
  const run: BeatModelRunner = async (chunks, fill) => {
    const input = new Float32Array(chunks * CHUNK_FRAMES * MEL.bins)
    fill(input)
    calls.push({ chunks, input })
    const beat = new Float32Array(chunks * CHUNK_FRAMES).fill(LOW)
    const downbeat = new Float32Array(chunks * CHUNK_FRAMES).fill(LOW)
    for (let c = 0; c < chunks; c++) {
      for (let t = 0; t < CHUNK_FRAMES; t++) {
        const frame = starts[c] + t
        if (frame < 50 || (frame - 50) % 25 !== 0) continue
        beat[c * CHUNK_FRAMES + t] = HIGH
        if ((frame - 50) % 100 === 0) downbeat[c * CHUNK_FRAMES + t] = HIGH
      }
    }
    return { beat, downbeat }
  }
  return { run, calls }
}

/** Arquivo que anota se foi lido. */
function watchedBlob(size = 3): { blob: Blob; wasRead: () => boolean } {
  let read = false
  const blob = {
    size,
    arrayBuffer: () => {
      read = true
      return Promise.resolve(new ArrayBuffer(size))
    },
  } as unknown as Blob
  return { blob, wasRead: () => read }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ritmo a partir das amostras (espectrograma → modelo → batidas)', () => {
  it('batidas a cada 0,5 s e tempos fortes a cada 2 s, com a peça em vários trechos', async () => {
    const samples = silence(60)
    const starts = chunkStarts(spectrogramFrames(samples.length)) // 3001 quadros: 3 trechos
    expect(starts).toHaveLength(3)
    const model = gridModel(starts)
    const rhythm = await rhythmFromSamples(samples, signal(), model.run)
    if (rhythm.status !== 'analyzed') throw new Error(`ritmo ${rhythm.status}`)
    expect(rhythm.version).toBe(RHYTHM_VERSION)
    expect(rhythm.beats).toBeInstanceOf(Float32Array)
    expect([...rhythm.beats]).toEqual(Array.from({ length: 119 }, (_, i) => 1 + i * 0.5)) // 1 s … 60 s
    expect([...rhythm.downbeats]).toEqual(Array.from({ length: 30 }, (_, i) => 1 + i * 2)) // 1 s … 59 s
    expect(rhythm.strength).toBeInstanceOf(Uint8Array)
    expect([...rhythm.strength]).toEqual(Array.from({ length: 119 }, () => Math.round(255 / (1 + Math.exp(-HIGH)))))
  })

  it('o modelo recebe os trechos da peça e o fill grava o espectrograma no lugar de cada um, na visão do tamanho certo', async () => {
    const samples = tone(40)
    const frames = spectrogramFrames(samples.length) // 2001
    const starts = chunkStarts(frames)
    expect(starts).toEqual([-6, 507])
    const model = gridModel(starts)
    await rhythmFromSamples(samples, signal(), model.run)
    expect(model.calls).toHaveLength(1)
    const { chunks, input } = model.calls[0]
    expect(chunks).toBe(2)
    expect(input).toHaveLength(2 * CHUNK_FRAMES * MEL.bins)
    const spect = await logMelSpectrogram(samples)
    const row = (data: Float32Array, index: number): number[] => [...data.subarray(index * MEL.bins, (index + 1) * MEL.bins)]
    const zeros = Array.from({ length: MEL.bins }, () => 0)
    expect(row(spect, 0)).not.toEqual(zeros)
    expect(row(input, 5)).toEqual(zeros) // borda antes da peça
    expect(row(input, 6)).toEqual(row(spect, 0))
    expect(row(input, CHUNK_FRAMES + 0)).toEqual(row(spect, 507))
    expect(row(input, CHUNK_FRAMES + 1493)).toEqual(row(spect, frames - 1))
    expect(row(input, CHUNK_FRAMES + 1494)).toEqual(zeros) // depois do fim da peça
  })

  it('largada no meio do modelo (algo começou a tocar): rejeita com o motivo', async () => {
    const controller = new AbortController()
    const run: BeatModelRunner = (_chunks, _fill, abort) =>
      new Promise((_resolve, reject) => {
        abort.addEventListener('abort', () => reject(abort.reason))
        controller.abort(new Error('tocou'))
      })
    await expect(rhythmFromSamples(silence(5), controller.signal, run)).rejects.toThrow('tocou')
  })

  it('largada no meio do espectrograma: rejeita sem chamar o modelo', async () => {
    const controller = new AbortController()
    const run = vi.fn<BeatModelRunner>()
    const analysis = rhythmFromSamples(silence(60), controller.signal, run)
    setTimeout(() => controller.abort(new Error('ao vivo')), 0) // entre uma fatia e outra do espectrograma
    await expect(analysis).rejects.toThrow('ao vivo')
    expect(run).not.toHaveBeenCalled()
  })
})

describe('análise do arquivo: limites', () => {
  it('25 min: "longa demais", sem ler o arquivo nem chamar o modelo', async () => {
    expect(MAX_RHYTHM_SECONDS).toBe(20 * 60)
    const run = vi.fn<BeatModelRunner>()
    const file = watchedBlob()
    await expect(analyzeRhythm(file.blob, 25 * 60, signal(), run)).resolves.toEqual(SKIPPED)
    expect(file.wasRead()).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('duração desconhecida (0, negativa ou não finita) ou fora dos limites da medição: pulada sem ler', async () => {
    const run = vi.fn<BeatModelRunner>()
    for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, MEASURE_MAX_SECONDS + 1]) {
      const file = watchedBlob()
      await expect(analyzeRhythm(file.blob, duration, signal(), run)).resolves.toEqual(SKIPPED)
      expect(file.wasRead()).toBe(false)
    }
    const huge = watchedBlob(MEASURE_MAX_BYTES + 1)
    await expect(analyzeRhythm(huge.blob, 60, signal(), run)).resolves.toEqual(SKIPPED)
    expect(huge.wasRead()).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('largada antes de começar: rejeita sem ler o arquivo', async () => {
    const controller = new AbortController()
    controller.abort(new Error('tocou'))
    const file = watchedBlob()
    await expect(analyzeRhythm(file.blob, 60, controller.signal, vi.fn<BeatModelRunner>())).rejects.toThrow('tocou')
    expect(file.wasRead()).toBe(false)
  })
})

describe('análise do arquivo: decodificação', () => {
  // Sem Web Audio no Node: decodificador de mentira, que devolve `decoded` com os canais dele. O
  // contexto da análise é criado uma vez só no módulo, então a mesma classe vale para todos os casos.
  let decoded: { channels: Float32Array[]; duration?: number } = { channels: [new Float32Array(1)] }
  const created: unknown[] = []
  class FakeOfflineContext {
    constructor(options: unknown) {
      created.push(options)
    }
    decodeAudioData(): Promise<AudioBuffer> {
      const { channels, duration } = decoded
      const length = channels[0].length
      return Promise.resolve({
        numberOfChannels: channels.length,
        length,
        sampleRate: MEL.sampleRate,
        duration: duration ?? length / MEL.sampleRate,
        getChannelData: (channel: number) => channels[channel],
      } as unknown as AudioBuffer)
    }
  }
  beforeEach(() => {
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext)
  })

  it('decodifica a 22 050 Hz num contexto próprio (um para a sessão) e mistura os canais pela média', async () => {
    const left = tone(40)
    decoded = { channels: [left, new Float32Array(left.length)] }
    const model = gridModel(chunkStarts(spectrogramFrames(left.length)))
    const rhythm = await analyzeRhythm(new Blob([new Uint8Array(3)]), 40, signal(), model.run)
    expect(rhythm.status).toBe('analyzed')
    await analyzeRhythm(new Blob([new Uint8Array(3)]), 40, signal(), model.run)
    expect(created).toEqual([{ numberOfChannels: 1, length: 1, sampleRate: 22050 }])
    // A entrada do modelo é o espectrograma da média dos canais (o tom com metade da amplitude).
    const mixed = await logMelSpectrogram(tone(40, 0.25))
    expect([...model.calls[0].input.subarray(6 * MEL.bins, 7 * MEL.bins)]).toEqual([...mixed.subarray(0, MEL.bins)])
  })

  it('decodificado mais longo que 20 min (duração do arquivo errada): pulada, sem chamar o modelo', async () => {
    decoded = { channels: [new Float32Array(1)], duration: MAX_RHYTHM_SECONDS + 1 }
    const run = vi.fn<BeatModelRunner>()
    await expect(analyzeRhythm(new Blob([new Uint8Array(3)]), 60, signal(), run)).resolves.toEqual(SKIPPED)
    expect(run).not.toHaveBeenCalled()
  })
})
