// Proteção da saída master (funções puras — testadas em tests/dynamics.test.ts).

/**
 * Ganho de compensação (dB) que o DynamicsCompressorNode aplica sozinho, pela especificação
 * da Web Audio: makeup = (1 / curva(0 dBFS))^0.6. Com knee 0, curva(0 dB) = T·(1 − 1/R) dB.
 * Ex.: T = −1 dB, R = 20 → +0,57 dB (é por isso que ele sozinho não é brickwall).
 */
export function limiterMakeupDb(thresholdDb: number, ratio: number): number {
  const fullRangeGainDb = thresholdDb * (1 - 1 / ratio)
  return -0.6 * fullRangeGainDb
}

/** Até aqui (≈ −0,45 dBFS) o clipper de segurança é transparente (linear). */
export const SAFETY_KNEE = 0.95
/** Teto absoluto da saída (≈ −0,09 dBFS): nada passa disso, nunca clipa o conversor. */
export const SAFETY_CEILING = 0.99

/**
 * Curva do clipper de segurança (WaveShaperNode): identidade até o joelho; acima, satura
 * suave (tanh, derivada contínua) em direção ao teto. Entradas além de ±1 ficam no fim da curva.
 */
export function safetyClipCurve(points = 4096, knee = SAFETY_KNEE, ceiling = SAFETY_CEILING): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(points)
  const headroom = ceiling - knee
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1
    const a = Math.abs(x)
    const y = a <= knee ? a : knee + headroom * Math.tanh((a - knee) / headroom)
    curve[i] = x < 0 ? -y : y
  }
  return curve
}
