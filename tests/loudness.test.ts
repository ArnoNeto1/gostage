import { describe, expect, it } from 'vitest'
import { LoudnessMeter, kWeighting, measureLoudness } from '../src/audio/loudness'

// Sinais de referência da EBU (Tech 3341, "minimum requirements"): seno de 1 kHz nos dois canais.

const RATE = 48000

/** Seno de 1 kHz com pico em `dbfs` (dBFS), por `seconds` segundos. */
function sine(dbfs: number, seconds: number, rate = RATE): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate))
  const amplitude = 10 ** (dbfs / 20)
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 1000 * i) / rate)
  return out
}

/** Trechos em sequência: [dBFS, segundos]; `null` = silêncio digital. */
function program(parts: ReadonlyArray<readonly [number | null, number]>, rate = RATE): Float32Array {
  const pieces = parts.map(([db, seconds]) => (db === null ? new Float32Array(Math.round(seconds * rate)) : sine(db, seconds, rate)))
  const out = new Float32Array(pieces.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const piece of pieces) {
    out.set(piece, at)
    at += piece.length
  }
  return out
}

const stereo = (signal: Float32Array): Float32Array[] => [signal, signal.slice()]

/** Tolerância da EBU Tech 3341 para a loudness integrada: ±0,1 LU. */
function expectLufs(value: number | null, expected: number): void {
  expect(value).not.toBeNull()
  expect(Math.abs((value ?? Number.NaN) - expected)).toBeLessThanOrEqual(0.1)
}

describe('filtro K (BS.1770-4)', () => {
  it('em 48 kHz, os coeficientes calculados batem com a tabela da norma', () => {
    const [shelf, highPass] = kWeighting(48000)
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 9)
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 9)
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 9)
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 9)
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 9)
    expect(highPass).toMatchObject({ b0: 1, b1: -2, b2: 1 })
    expect(highPass.a1).toBeCloseTo(-1.99004745483398, 9)
    expect(highPass.a2).toBeCloseTo(0.99007225036621, 9)
  })
})

describe('loudness integrada (referência EBU)', () => {
  it('seno de 1 kHz a −23 dBFS nos dois canais = −23,0 LUFS; a −33 dBFS = −33,0', () => {
    expectLufs(measureLoudness(stereo(sine(-23, 20)), RATE).lufs, -23)
    expectLufs(measureLoudness(stereo(sine(-33, 20)), RATE).lufs, -33)
  })

  it('em 44,1 kHz (coeficientes da taxa real) também dá −23,0', () => {
    expectLufs(measureLoudness(stereo(sine(-23, 20, 44100)), 44100).lufs, -23)
  })

  it('gate relativo: −36 / −23 / −36 dBFS (10, 60, 10 s) = −23,0', () => {
    const signal = program([[-36, 10], [-23, 60], [-36, 10]])
    expectLufs(measureLoudness(stereo(signal), RATE).lufs, -23)
  })

  it('gates absoluto e relativo: −72 / −36 / −23 / −36 / −72 dBFS (10, 10, 60, 10, 10 s) = −23,0', () => {
    const signal = program([[-72, 10], [-36, 10], [-23, 60], [-36, 10], [-72, 10]])
    expectLufs(measureLoudness(stereo(signal), RATE).lufs, -23)
  })

  it('−26 / −20 / −26 dBFS (20, 20,1, 20 s) = −23,0', () => {
    const signal = program([[-26, 20], [-20, 20.1], [-26, 20]])
    expectLufs(measureLoudness(stereo(signal), RATE).lufs, -23)
  })

  it('silêncio fica fora do gate: só silêncio não tem loudness; música + silêncio = só a música', () => {
    expect(measureLoudness(stereo(new Float32Array(RATE * 5)), RATE)).toEqual({ lufs: null, peakDb: null })
    const signal = program([[null, 10], [-23, 20], [null, 20]])
    expectLufs(measureLoudness(stereo(signal), RATE).lufs, -23)
  })

  it('menos de 400 ms não forma bloco: sem loudness, mas com pico', () => {
    const result = measureLoudness(stereo(sine(-6, 0.3)), RATE)
    expect(result.lufs).toBeNull()
    expect(result.peakDb).toBeCloseTo(-6, 1)
  })

  it('mono conta como dual mono (o mesmo nas duas caixas): igual ao estéreo com o sinal nos dois canais', () => {
    const signal = sine(-23, 20)
    const mono = measureLoudness([signal], RATE)
    expectLufs(mono.lufs, -23)
    expect(mono.lufs).toBeCloseTo(measureLoudness(stereo(signal), RATE).lufs ?? 0, 6)
  })

  it('pico de amostra em dBFS (o maior entre os canais)', () => {
    const left = sine(-23, 2)
    const right = sine(-30, 2)
    right[1000] = -0.5
    expect(measureLoudness([left, right], RATE).peakDb).toBeCloseTo(-6.02, 2)
    expect(measureLoudness(stereo(sine(-23, 2)), RATE).peakDb).toBeCloseTo(-23, 2)
  })

  it('em trechos de qualquer tamanho (como no worker) dá o mesmo que de uma vez', () => {
    const signal = program([[-30, 3], [-18, 7.3], [null, 2], [-24, 5]])
    const whole = measureLoudness(stereo(signal), RATE)
    const meter = new LoudnessMeter(RATE, 2)
    for (let at = 0; at < signal.length; ) {
      const size = 1 + ((at * 7919) % 30011) // tamanhos irregulares, sem alinhar com os 100 ms
      const end = Math.min(signal.length, at + size)
      meter.push([signal.subarray(at, end), signal.subarray(at, end)])
      at = end
    }
    const streamed = meter.result()
    expect(streamed.lufs).toBeCloseTo(whole.lufs ?? 0, 9)
    expect(streamed.peakDb).toBe(whole.peakDb)
  })
})
