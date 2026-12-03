import { describe, expect, it } from 'vitest'
import { MEASURE_MAX_BYTES, MEASURE_MAX_SECONDS } from '../src/audio/constants'
import { TOO_LONG, analyzeAudio, withinMeasureLimits } from '../src/audio/loudnessAnalysis'

// Sem Web Audio no Node: qualquer tentativa de decodificar falharia. Os casos que não devem
// decodificar respondem sem tocar no decodificador.

const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' })
const signal = (): AbortSignal => new AbortController().signal

describe('limites da análise (decodificar sem limite derruba a página)', () => {
  it('só decodifica com a duração conhecida, até 15 min e até 300 MB', () => {
    expect(withinMeasureLimits(60, 1000)).toBe(true)
    expect(withinMeasureLimits(MEASURE_MAX_SECONDS, MEASURE_MAX_BYTES)).toBe(true)
    expect(withinMeasureLimits(MEASURE_MAX_SECONDS + 1, 1000)).toBe(false)
    expect(withinMeasureLimits(60, MEASURE_MAX_BYTES + 1)).toBe(false)
  })

  it('duração desconhecida (ausente, 0 ou não finita) conta como longa demais', () => {
    for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
      expect(withinMeasureLimits(duration, 1000)).toBe(false)
    }
  })

  it('áudio sem duração conhecida nem é decodificado: fica "longo demais", sem forma de onda', async () => {
    for (const duration of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(analyzeAudio(blob, duration, signal())).resolves.toEqual(TOO_LONG)
    }
    expect(TOO_LONG).toEqual({ loudness: { status: 'tooLong' }, waveform: null })
  })

  it('arquivo longo ou grande demais também não', async () => {
    await expect(analyzeAudio(blob, MEASURE_MAX_SECONDS + 1, signal())).resolves.toEqual(TOO_LONG)
    const huge = { size: MEASURE_MAX_BYTES + 1, arrayBuffer: () => Promise.reject(new Error('leu o arquivo')) } as unknown as Blob
    await expect(analyzeAudio(huge, 60, signal())).resolves.toEqual(TOO_LONG)
  })

  it('análise largada antes de começar não lê nem decodifica o arquivo', async () => {
    const controller = new AbortController()
    controller.abort()
    let read = false
    const watched = {
      size: 3,
      arrayBuffer: () => {
        read = true
        return blob.arrayBuffer()
      },
    } as unknown as Blob
    await expect(analyzeAudio(watched, 60, controller.signal)).rejects.toThrow()
    expect(read).toBe(false)
  })
})
