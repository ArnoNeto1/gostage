/** Trechos de 1500 quadros do Beat This! (split_piece e aggregate_prediction oficiais). */
export const CHUNK_FRAMES = 1500
export const CHUNK_BORDER = 6
const BINS = 128
const PASSO = CHUNK_FRAMES - 2 * CHUNK_BORDER // 1488

/** Início de cada trecho (split_piece com avoid_short_end). Pode ser negativo (borda). */
export function chunkStarts(frames: number): number[] {
  const starts: number[] = []
  for (let s = -CHUNK_BORDER; s < frames - CHUNK_BORDER; s += PASSO) starts.push(s)
  if (frames > PASSO && starts.length > 0) {
    starts[starts.length - 1] = frames - (CHUNK_FRAMES - CHUNK_BORDER)
  }
  return starts
}

/**
 * Grava os trechos em `out` (trecho, quadro, 128 faixas). Fora da peça vale zero:
 * o oficial também põe zeros nas bordas, e a peça curta é completada até 1500
 * porque o ONNX tem forma fixa (no log-mel, zero é silêncio digital).
 */
export function packChunks(
  spect: Float32Array,
  frames: number,
  starts: readonly number[],
  out: Float32Array,
): void {
  const tamanho = CHUNK_FRAMES * BINS
  for (let c = 0; c < starts.length; c++) {
    const base = c * tamanho
    const ini = Math.max(0, -starts[c])
    const fim = Math.min(CHUNK_FRAMES, frames - starts[c])
    out.fill(0, base, base + tamanho)
    if (fim <= ini) continue
    const de = (starts[c] + ini) * BINS
    out.set(spect.subarray(de, de + (fim - ini) * BINS), base + ini * BINS)
  }
}

/** keep_first: junta as previsões cortando a borda; o que ninguém escreve fica -1000. */
export function aggregateChunks(
  beat: Float32Array,
  downbeat: Float32Array,
  starts: readonly number[],
  frames: number,
): { beat: Float32Array; downbeat: Float32Array } {
  const b = new Float32Array(frames).fill(-1000)
  const d = new Float32Array(frames).fill(-1000)
  // do último para o primeiro: trechos anteriores sobrescrevem os posteriores
  for (let c = starts.length - 1; c >= 0; c--) {
    const base = c * CHUNK_FRAMES
    for (let t = CHUNK_BORDER; t < CHUNK_FRAMES - CHUNK_BORDER; t++) {
      const pos = starts[c] + t
      if (pos < 0 || pos >= frames) continue
      b[pos] = beat[base + t]
      d[pos] = downbeat[base + t]
    }
  }
  return { beat: b, downbeat: d }
}
