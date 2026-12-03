// CRC-32 (o do ZIP: polinômio 0xEDB88320, refletido), por tabela. Testado em tests/crc32.test.ts.

const TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/**
 * CRC-32 de `data`. Para continuar um cálculo em pedaços, passe o CRC do pedaço anterior:
 * `crc32(b, crc32(a))` é o CRC de `a` seguido de `b`.
 */
export function crc32(data: Uint8Array, previous = 0): number {
  let crc = ~previous
  for (let i = 0; i < data.length; i++) crc = TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return ~crc >>> 0
}

/**
 * CRC-32 de um Blob lido em fluxo (`blob.stream()`): o arquivo nunca vai inteiro para a memória.
 * Entre um pedaço e outro, confere o `signal` (a cópia é interrompida assim que o som começa).
 */
export async function crc32OfBlob(blob: Blob, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted()
  const reader = blob.stream().getReader()
  let crc = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return crc
      crc = crc32(value, crc)
      signal?.throwIfAborted()
    }
  } finally {
    // Interrompido no meio: solta o arquivo (o resto não é lido).
    void reader.cancel().catch(() => undefined)
  }
}
