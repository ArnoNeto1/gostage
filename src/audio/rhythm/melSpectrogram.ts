import { fft } from './fft'

/** Parâmetros do espectrograma do Beat This! (torchaudio MelSpectrogram). */
export const MEL = {
  sampleRate: 22050,
  nFft: 1024,
  hop: 441,
  fMin: 30,
  fMax: 11000,
  bins: 128,
  logMultiplier: 1000,
} as const

const FREQS = MEL.nFft / 2 + 1 // 513
const BORDA = MEL.nFft / 2 // 512
const QUADROS_POR_FATIA = 1000

/** Número de quadros: 1 + floor(amostras / 441). */
export function spectrogramFrames(samples: number): number {
  return 1 + Math.floor(samples / MEL.hop)
}

// Escala mel slaney: linear até 1 kHz, logarítmica acima.
const F_SP = 200 / 3
const LOGSTEP = Math.log(6.4) / 27
const hzParaMel = (f: number) => (f >= 1000 ? 15 + Math.log(f / 1000) / LOGSTEP : f / F_SP)
const melParaHz = (m: number) => (m >= 15 ? 1000 * Math.exp(LOGSTEP * (m - 15)) : F_SP * m)

interface Faixa {
  inicio: number
  pesos: Float64Array
}

let janela: Float64Array | null = null
let banco: Faixa[] | null = null

function janelaHann(): Float64Array {
  if (!janela) {
    janela = new Float64Array(MEL.nFft)
    for (let n = 0; n < MEL.nFft; n++) janela[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / MEL.nFft)
  }
  return janela
}

/** Banco mel esparso: cada faixa guarda só os bins com peso. */
function bancoMel(): Faixa[] {
  if (banco) return banco
  const mMin = hzParaMel(MEL.fMin)
  const mMax = hzParaMel(MEL.fMax)
  const pontos = MEL.bins + 2
  const fPts = new Float64Array(pontos)
  for (let i = 0; i < pontos; i++) fPts[i] = melParaHz(mMin + ((mMax - mMin) * i) / (pontos - 1))
  const freqs = new Float64Array(FREQS)
  for (let k = 0; k < FREQS; k++) freqs[k] = (k * (MEL.sampleRate / 2)) / (FREQS - 1)
  const faixas: Faixa[] = []
  for (let j = 0; j < MEL.bins; j++) {
    const dBaixo = fPts[j + 1]! - fPts[j]!
    const dCima = fPts[j + 2]! - fPts[j + 1]!
    let inicio = -1
    let fim = -1
    const todos = new Float64Array(FREQS)
    for (let k = 0; k < FREQS; k++) {
      const sobe = (freqs[k]! - fPts[j]!) / dBaixo
      const desce = (fPts[j + 2]! - freqs[k]!) / dCima
      const w = Math.max(0, Math.min(sobe, desce))
      todos[k] = w
      if (w > 0) {
        if (inicio < 0) inicio = k
        fim = k
      }
    }
    faixas.push(inicio < 0 ? { inicio: 0, pesos: new Float64Array(0) } : { inicio, pesos: todos.slice(inicio, fim + 1) })
  }
  banco = faixas
  return faixas
}

/** Índice refletido (sem repetir a amostra da ponta) para a borda do sinal. */
function refletido(i: number, n: number): number {
  if (n < 2) return 0
  const periodo = 2 * (n - 1)
  let m = ((i % periodo) + periodo) % periodo
  if (m >= n) m = periodo - m
  return m
}

/** log(1 + 1000·mel) igual ao torchaudio: quadros × 128, quadro a quadro. */
export async function logMelSpectrogram(samples: Float32Array, signal?: AbortSignal): Promise<Float32Array> {
  signal?.throwIfAborted()
  const n = samples.length
  const quadros = spectrogramFrames(n)
  const saida = new Float32Array(quadros * MEL.bins)
  const hann = janelaHann()
  const faixas = bancoMel()
  const re = new Float64Array(MEL.nFft)
  const im = new Float64Array(MEL.nFft)
  const modulo = new Float64Array(FREQS)
  const escala = 1 / Math.sqrt(MEL.nFft)

  for (let q = 0; q < quadros; q++) {
    if (q > 0 && q % QUADROS_POR_FATIA === 0) {
      await new Promise<void>((r) => setTimeout(r, 0))
      signal?.throwIfAborted()
    }
    const ini = q * MEL.hop - BORDA
    for (let i = 0; i < MEL.nFft; i++) {
      const pos = ini + i
      const v = n === 0 ? 0 : samples[pos >= 0 && pos < n ? pos : refletido(pos, n)]!
      re[i] = v * hann[i]!
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k < FREQS; k++) modulo[k] = Math.hypot(re[k]!, im[k]!) * escala
    const base = q * MEL.bins
    for (let j = 0; j < MEL.bins; j++) {
      const { inicio, pesos } = faixas[j]!
      let soma = 0
      for (let p = 0; p < pesos.length; p++) soma += pesos[p]! * modulo[inicio + p]!
      saida[base + j] = Math.log1p(MEL.logMultiplier * soma)
    }
  }
  return saida
}
