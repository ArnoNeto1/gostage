/** FFT de raiz 2, no lugar, com tabelas pré-calculadas por tamanho. */

interface Tabelas {
  cos: Float64Array
  sin: Float64Array
  inverso: Uint32Array
}

const cache = new Map<number, Tabelas>()

function tabelas(n: number): Tabelas {
  const feitas = cache.get(n)
  if (feitas) return feitas
  if (n < 2 || (n & (n - 1)) !== 0) throw new Error(`FFT pede tamanho potência de 2, veio ${n}`)
  const cos = new Float64Array(n / 2)
  const sin = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n)
    sin[i] = -Math.sin((2 * Math.PI * i) / n)
  }
  const bits = Math.log2(n)
  const inverso = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
    inverso[i] = r
  }
  const novas = { cos, sin, inverso }
  cache.set(n, novas)
  return novas
}

/** Transformada direta (e^{-i...}) no lugar. `re` e `im` têm o mesmo tamanho, potência de 2. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  const { cos, sin, inverso } = tabelas(n)
  for (let i = 0; i < n; i++) {
    const j = inverso[i]!
    if (j > i) {
      const tr = re[i]!
      re[i] = re[j]!
      re[j] = tr
      const ti = im[i]!
      im[i] = im[j]!
      im[j] = ti
    }
  }
  for (let tam = 2; tam <= n; tam <<= 1) {
    const meio = tam >> 1
    const passo = n / tam
    for (let ini = 0; ini < n; ini += tam) {
      for (let k = 0; k < meio; k++) {
        const wr = cos[k * passo]!
        const wi = sin[k * passo]!
        const a = ini + k
        const b = a + meio
        const xr = re[b]! * wr - im[b]! * wi
        const xi = re[b]! * wi + im[b]! * wr
        re[b] = re[a]! - xr
        im[b] = im[a]! - xi
        re[a] = re[a]! + xr
        im[a] = im[a]! + xi
      }
    }
  }
}
