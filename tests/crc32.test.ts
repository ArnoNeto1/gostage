import { describe, expect, it } from 'vitest'
import { crc32, crc32OfBlob } from '../src/backup/crc32'

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text)

/** Bytes pseudo-aleatórios, reproduzíveis. */
function noise(length: number, seed = 7): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  let x = seed
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    out[i] = x >>> 24
  }
  return out
}

describe('CRC-32', () => {
  it('vetor conhecido: "123456789" → 0xCBF43926', () => {
    expect(crc32(ascii('123456789'))).toBe(0xcbf43926)
  })

  it('outros valores de referência (zlib) e o vazio', () => {
    expect(crc32(new Uint8Array(0))).toBe(0)
    expect(crc32(ascii('a'))).toBe(0xe8b7be43)
    expect(crc32(ascii('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339)
  })

  it('em pedaços dá o mesmo que de uma vez', () => {
    const data = noise(10_000)
    const whole = crc32(data)
    let chained = 0
    for (let at = 0; at < data.length; at += 777) chained = crc32(data.subarray(at, at + 777), chained)
    expect(chained).toBe(whole)
  })

  it('lendo o Blob em fluxo (vários pedaços) dá o mesmo que os bytes', async () => {
    const data = noise(300_000, 42)
    const blob = new Blob([data.subarray(0, 100_000), data.subarray(100_000)])
    expect(await crc32OfBlob(blob)).toBe(crc32(data))
    expect(await crc32OfBlob(new Blob([]))).toBe(0)
  })

  it('interrompido pelo signal: para de ler e avisa', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(crc32OfBlob(new Blob([noise(1000)]), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
