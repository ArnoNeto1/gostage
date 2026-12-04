/** Escolha das batidas: Postprocessor('minimal') do Beat This!. */
export const FPS = 50
const RAIO = 3 // max_pool1d de 7, passo 1, preenchimento 3 (com -infinito)

/** Troca grupos de quadros vizinhos (distância ≤ width) pela média corrente, como o oficial. */
export function deduplicatePeaks(frames: readonly number[], width = 1): number[] {
  const result: number[] = []
  if (frames.length === 0) return result
  let p = frames[0]
  let c = 1
  for (let i = 1; i < frames.length; i++) {
    const p2 = frames[i]
    if (p2 - p <= width) {
      c++
      p += (p2 - p) / c
    } else {
      result.push(p)
      p = p2
      c = 1
    }
  }
  result.push(p)
  return result
}

/** Quadros em que o logit é o máximo de ±3 quadros e passa de 0. */
function picos(logits: Float32Array): number[] {
  const n = logits.length
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const v = logits[i]
    if (!(v > 0)) continue
    let ehMax = true
    const de = Math.max(0, i - RAIO)
    const ate = Math.min(n - 1, i + RAIO)
    for (let j = de; j <= ate; j++) {
      if (logits[j] > v) {
        ehMax = false
        break
      }
    }
    if (ehMax) out.push(i)
  }
  return out
}

/** Índice da batida mais perto de `t` (empate: a primeira). `beats` está em ordem. */
function maisPerto(beats: readonly number[], t: number): number {
  let lo = 0
  let hi = beats.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (beats[mid] < t) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(beats[lo - 1] - t) <= Math.abs(beats[lo] - t)) return lo - 1
  return lo
}

export function pickBeats(
  beat: Float32Array,
  downbeat: Float32Array,
): { beats: number[]; downbeats: number[] } {
  const beats = deduplicatePeaks(picos(beat), 1).map((f) => f / FPS)
  let downs = deduplicatePeaks(picos(downbeat), 1).map((f) => f / FPS)
  if (beats.length > 0) downs = downs.map((t) => beats[maisPerto(beats, t)])
  // np.unique: ordenado e sem repetidos
  const unicos = [...new Set(downs)].sort((a, b) => a - b)
  return { beats, downbeats: unicos }
}

/** Força de cada batida: sigmoide do logit, em 0–255. Quadro fracionário: o maior dos vizinhos. */
export function beatStrength(beat: Float32Array, beats: readonly number[]): Uint8Array {
  const out = new Uint8Array(beats.length)
  const ultimo = beat.length - 1
  for (let i = 0; i < beats.length; i++) {
    const f = beats[i] * FPS
    const lo = Math.min(ultimo, Math.max(0, Math.floor(f + 1e-6)))
    const fracionario = Math.abs(f - Math.round(f)) > 1e-6
    const hi = fracionario ? Math.min(ultimo, lo + 1) : lo
    const logit = Math.max(beat[lo], beat[hi])
    out[i] = Math.round(255 / (1 + Math.exp(-logit)))
  }
  return out
}
