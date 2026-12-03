import { describe, expect, it, vi } from 'vitest'
import { encodeWav, encodeWavInParts } from '../src/audio/wav'

/** Os canais no formato que o encodeWav lê (só os quatro campos que ele usa). */
function audioBuffer(channels: Float32Array[], sampleRate = 44100): AudioBuffer {
  const pcm: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'sampleRate' | 'getChannelData'> = {
    numberOfChannels: channels.length,
    length: channels[0].length,
    sampleRate,
    getChannelData: (channel) => channels[channel] as Float32Array<ArrayBuffer>,
  }
  return pcm as AudioBuffer
}

const bytes = async (blob: Blob): Promise<number[]> => Array.from(new Uint8Array(await blob.arrayBuffer()))

/** Áudio de teste com os casos de borda da conversão: ±1 exatos, acima de 0 dBFS, −0, NaN e quase-zeros. */
function channel(frames: number, seed: number): Float32Array {
  const edges = [1, -1, 1.5, -1.5, -0, Number.NaN, 0.99999, -0.99999, 1e-7, -1e-7, 0.5, -0.5]
  return Float32Array.from({ length: frames }, (_, i) => (i % 5 === 0 ? edges[(i + seed) % edges.length] : Math.sin(i * 0.37 + seed) * 1.2))
}

describe('WAV em partes', () => {
  it('sai byte a byte igual ao do encodeWav, em qualquer tamanho de parte', async () => {
    for (const frames of [0, 1, 7, 1000, 16_387]) {
      for (const count of [1, 2]) {
        const channels = Array.from({ length: count }, (_, c) => channel(frames, c * 3))
        const expected = await bytes(encodeWav(audioBuffer(channels)))
        for (const partFrames of [1, 7, 64, undefined]) {
          if (frames > 1000 && partFrames === 1) continue // 16 mil partes: lento à toa
          const blob = await encodeWavInParts(channels, 44100, { partFrames })
          expect(blob.type).toBe('audio/wav')
          expect(await bytes(blob)).toEqual(expected)
        }
      }
    }
  })

  it('com fator: igual a multiplicar o áudio em float32 e depois codificar — sem mexer nos canais', async () => {
    const channels = [channel(3000, 1), channel(3000, 2)]
    const before = channels.map((data) => Array.from(data))
    for (const gain of [0.999 / 1.5, 0.5, 0]) {
      const scaled = channels.map((data) => data.map((sample) => sample * gain)) // Float32Array: arredonda como antes
      const expected = await bytes(encodeWav(audioBuffer(scaled)))
      expect(await bytes(await encodeWavInParts(channels, 44100, { gain, partFrames: 100 }))).toEqual(expected)
    }
    expect(channels.map((data) => Array.from(data))).toEqual(before)
  })

  it('muitas partes (juntadas em Blobs pelo caminho) continuam no lugar certo', async () => {
    const channels = [channel(500, 4), channel(500, 5)]
    const expected = await bytes(encodeWav(audioBuffer(channels)))
    expect(await bytes(await encodeWavInParts(channels, 44100, { partFrames: 3 }))).toEqual(expected)
  })

  it('chama a pausa entre as partes; pausa que rejeita (cancelado) para a gravação', async () => {
    const channels = [channel(100, 1), channel(100, 2)]
    const pause = vi.fn(async () => undefined)
    await encodeWavInParts(channels, 44100, { partFrames: 30, pause })
    expect(pause).toHaveBeenCalledTimes(3) // 4 partes
    const stop = new Error('cancelado')
    await expect(encodeWavInParts(channels, 44100, { partFrames: 30, pause: () => Promise.reject(stop) })).rejects.toBe(stop)
  })

  it('confere a entrada: canais de tamanhos diferentes, nenhum canal ou parte inválida dão erro', async () => {
    await expect(encodeWavInParts([new Float32Array(3), new Float32Array(2)], 44100)).rejects.toThrow(RangeError)
    await expect(encodeWavInParts([], 44100)).rejects.toThrow(RangeError)
    await expect(encodeWavInParts([new Float32Array(3)], 44100, { partFrames: 0 })).rejects.toThrow(RangeError)
  })
})
