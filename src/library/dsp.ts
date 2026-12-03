import { measureLoudness, type Biquad } from '../audio/loudness'

// Ferramentas de síntese da biblioteca de efeitos: funções puras sobre Float32Array, sem Web Audio.
// O som sai igual em qualquer navegador e nos testes (tests/librarySynth.test.ts), que rodam no Node.

/** Taxa dos sons sintetizados (Hz). */
export const SYNTH_RATE = 48_000

/** ln(1000): uma queda de 60 dB em escala natural. */
const LN_1000 = Math.log(1000)

/** Abaixo disto (−120 dBFS) uma parcial já não conta: o laço para de somar. */
const INAUDIBLE = 1e-6

/** Som estéreo: um Float32Array por canal, os dois do mesmo tamanho. */
export interface Stereo {
  readonly rate: number
  readonly channels: readonly [Float32Array, Float32Array]
}

/** Silêncio estéreo de `seconds` segundos. */
export function silence(seconds: number, rate = SYNTH_RATE): Stereo {
  const frames = Math.max(0, Math.round(seconds * rate))
  return { rate, channels: [new Float32Array(frames), new Float32Array(frames)] }
}

export const frameCount = (audio: Stereo): number => audio.channels[0].length

/** Pseudoaleatório com semente (mulberry32): o mesmo som toda vez. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Ganhos esquerdo e direito com potência constante: −1 = esquerda, 0 = centro, 1 = direita. */
export function panGains(pan: number): readonly [number, number] {
  const angle = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4
  return [Math.cos(angle), Math.sin(angle)]
}

/** Um modo de vibração: senoide que nasce no golpe e decai exponencialmente. */
export interface Mode {
  /** Frequência (Hz). */
  freq: number
  /** Amplitude no golpe (escala cheia = 1). */
  amp: number
  /** Tempo até cair 60 dB (s). `Infinity` = som sustentado (o envelope vem depois). */
  t60: number
  /** Começo (s). */
  at?: number
  /** −1 (esquerda) a 1 (direita). */
  pan?: number
  /** Fase inicial (rad). 0 = seno: nasce do zero, como num golpe. */
  phase?: number
  /**
   * "Florescer" (s): a parcial cresce com esta constante de tempo antes de decair, em vez de nascer
   * cheia (diferença de duas exponenciais, com o pico em `amp`). Os agudos de um gongo fazem isso.
   */
  bloom?: number
}

const decayPerSample = (t60: number, rate: number): number => (Number.isFinite(t60) ? Math.exp(-LN_1000 / (t60 * rate)) : 1)

/** Amostras até a amplitude `amp` cair abaixo do audível (sem fim se não decai). */
function audibleLength(amp: number, decay: number): number {
  if (decay >= 1) return Number.POSITIVE_INFINITY
  return Math.max(0, Math.ceil(Math.log(INAUDIBLE / Math.abs(amp)) / Math.log(decay)))
}

/**
 * Soma um modo aos dois canais. A senoide amortecida sai da rotação de um fasor (uma multiplicação
 * complexa por amostra, sem seno por amostra); com `bloom`, dois fasores no mesmo laço.
 */
export function addMode(audio: Stereo, mode: Mode): void {
  const { freq, amp, t60, at = 0, pan = 0, phase = 0, bloom = 0 } = mode
  const { rate } = audio
  const [left, right] = audio.channels
  const start = Math.max(0, Math.round(at * rate))
  if (!(freq > 0 && freq < rate / 2) || !(amp !== 0 && Number.isFinite(amp)) || !(t60 > 0) || start >= left.length) return
  const w = (2 * Math.PI * freq) / rate
  const cos = Math.cos(w)
  const sin = Math.sin(w)
  const [gl, gr] = panGains(pan)

  const slow = decayPerSample(t60, rate)
  let scale = 1
  let fast = 0
  if (bloom > 0 && Number.isFinite(t60)) {
    // e^(−t/τd) − e^(−t/τb): começa em 0, sobe e decai; o pico (em t*) vira `amp`.
    const tauD = t60 / LN_1000
    const tauB = Math.min(bloom, tauD / 2)
    const peakAt = (Math.log(tauD / tauB) * tauD * tauB) / (tauD - tauB)
    scale = 1 / (Math.exp(-peakAt / tauD) - Math.exp(-peakAt / tauB))
    fast = Math.exp(-1 / (tauB * rate))
  }
  const a = amp * scale
  const end = Math.min(left.length, start + audibleLength(a, slow))
  // Fasor lento (o som) e rápido (o que é subtraído no começo, quando floresce).
  let re = a * Math.cos(phase)
  let im = a * Math.sin(phase)
  let fre = fast > 0 ? re : 0
  let fim = fast > 0 ? im : 0
  const sr = slow * cos
  const si = slow * sin
  const fr = fast * cos
  const fi = fast * sin
  for (let n = start; n < end; n++) {
    const value = im - fim
    left[n] += gl * value
    right[n] += gr * value
    const next = re * sr - im * si
    im = re * si + im * sr
    re = next
    if (fast > 0) {
      const fnext = fre * fr - fim * fi
      fim = fre * fi + fim * fr
      fre = fnext
    }
  }
}

/**
 * Modo em "dupla": duas componentes a `beat` Hz uma da outra (peso 62/38), como os modos quase
 * iguais de um sino de verdade. O som respira (batimento) em vez de ficar parado. `beat` 0 = simples.
 */
export function addDoublet(audio: Stereo, mode: Mode, beat: number): void {
  if (!(beat > 0)) {
    addMode(audio, mode)
    return
  }
  const pan = mode.pan ?? 0
  addMode(audio, { ...mode, freq: mode.freq - beat / 2, amp: mode.amp * 0.62, pan: pan - 0.08 })
  addMode(audio, { ...mode, freq: mode.freq + beat / 2, amp: mode.amp * 0.38, pan: pan + 0.08 })
}

/** Ressonador de dois polos (um modo) excitado por um sinal; soma a resposta aos dois canais. */
export function addResonance(audio: Stereo, input: Float32Array, mode: { freq: number; amp: number; t60: number; pan?: number }): void {
  const [left, right] = audio.channels
  const r = decayPerSample(mode.t60, audio.rate)
  const w = (2 * Math.PI * mode.freq) / audio.rate
  const a1 = 2 * r * Math.cos(w)
  const a2 = r * r
  // Um impulso unitário responde com amplitude `amp` (a resposta do ressonador é sen((n+1)w)/sen(w)).
  const g = mode.amp * Math.sin(w)
  const [gl, gr] = panGains(mode.pan ?? 0)
  const length = Math.min(left.length, input.length)
  let y1 = 0
  let y2 = 0
  for (let n = 0; n < length; n++) {
    const y = a1 * y1 - a2 * y2 + g * input[n]
    left[n] += gl * y
    right[n] += gr * y
    y2 = y1
    y1 = y
  }
}

// ---------------------------------------------------------------------------- filtros (RBJ)

function rbj(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad {
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 }
}

export function lowPass(freq: number, q: number, rate = SYNTH_RATE): Biquad {
  const w = (2 * Math.PI * freq) / rate
  const alpha = Math.sin(w) / (2 * q)
  const c = Math.cos(w)
  return rbj((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha)
}

export function highPass(freq: number, q: number, rate = SYNTH_RATE): Biquad {
  const w = (2 * Math.PI * freq) / rate
  const alpha = Math.sin(w) / (2 * q)
  const c = Math.cos(w)
  return rbj((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha)
}

/** Passa-faixa com ganho 0 dB no centro. */
export function bandPass(freq: number, q: number, rate = SYNTH_RATE): Biquad {
  const w = (2 * Math.PI * freq) / rate
  const alpha = Math.sin(w) / (2 * q)
  return rbj(alpha, 0, -alpha, 1 + alpha, -2 * Math.cos(w), 1 - alpha)
}

/** Filtra no lugar (forma direta II transposta). */
export function applyFilter(data: Float32Array, { b0, b1, b2, a1, a2 }: Biquad): void {
  let z1 = 0
  let z2 = 0
  for (let n = 0; n < data.length; n++) {
    const x = data[n]
    const y = b0 * x + z1
    z1 = b1 * x - a1 * y + z2
    z2 = b2 * x - a2 * y
    data[n] = y
  }
}

// ---------------------------------------------------------------------------- ruído

/** Ruído branco uniforme (−1 a 1). */
export function whiteNoise(frames: number, random: () => number): Float32Array {
  const data = new Float32Array(frames)
  for (let n = 0; n < frames; n++) data[n] = random() * 2 - 1
  return data
}

/**
 * Ruído rosa (−3 dB por oitava): ruído branco no filtro de Paul Kellet ("refined", sete polos). O
 * filtro foi calculado para 44,1 kHz; em 48 kHz os polos sobem 9% e a inclinação continua a mesma
 * (1/f mudado de lugar no eixo é 1/f com outro ganho).
 */
export function pinkNoise(frames: number, random: () => number): Float32Array {
  const data = new Float32Array(frames)
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let b4 = 0
  let b5 = 0
  let b6 = 0
  for (let n = 0; n < frames; n++) {
    const white = random() * 2 - 1
    b0 = 0.99886 * b0 + white * 0.0555179
    b1 = 0.99332 * b1 + white * 0.0750759
    b2 = 0.969 * b2 + white * 0.153852
    b3 = 0.8665 * b3 + white * 0.3104856
    b4 = 0.55 * b4 + white * 0.5329522
    b5 = -0.7616 * b5 - white * 0.016898
    data[n] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362
    b6 = white * 0.115926
  }
  return data
}

/** Rajada de ruído filtrado (golpe, contato, chiado), somada aos canais. */
export interface NoiseBurst {
  at?: number
  /** Nível no pico. */
  level: number
  /** Tempo até cair 60 dB (s). */
  t60: number
  /** Subida (constante de tempo, s); 0 = começa cheia. */
  rise?: number
  /** Filtro do ruído. */
  filter: Biquad
  pan?: number
  /** Ruído diferente em cada canal (largo); senão, o mesmo nos dois (centrado no pan). */
  wide?: boolean
}

export function addNoiseBurst(audio: Stereo, burst: NoiseBurst, random: () => number): void {
  const { at = 0, level, t60, rise = 0, filter, pan = 0, wide = false } = burst
  const [left, right] = audio.channels
  const start = Math.max(0, Math.round(at * audio.rate))
  const length = Math.min(left.length - start, Math.ceil((t60 / 60) * 120 * audio.rate) + Math.ceil(rise * 5 * audio.rate))
  if (length <= 0 || !(level > 0)) return
  const decay = decayPerSample(t60, audio.rate)
  const grow = rise > 0 ? Math.exp(-1 / (rise * audio.rate)) : 0
  const noises = [whiteNoise(length, random), wide ? whiteNoise(length, random) : null]
  for (const noise of noises) if (noise) applyFilter(noise, filter)
  const [gl, gr] = wide ? [Math.SQRT1_2, Math.SQRT1_2] : panGains(pan)
  const l = noises[0] as Float32Array
  const r = noises[1] ?? l
  let env = level
  let pending = rise > 0 ? 1 : 0
  for (let i = 0; i < length; i++) {
    const gain = env * (1 - pending)
    left[start + i] += gl * gain * l[i]
    right[start + i] += gr * gain * r[i]
    env *= decay
    pending *= grow
  }
}

// ---------------------------------------------------------------------------- envelopes e nível

/** Rampa de cosseno levantado: 0 em `i` = 0, 1 em `i` = `n` (começa e termina sem quina). */
export const raisedCosine = (i: number, n: number): number => (n <= 0 ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * Math.min(i, n)) / n))

/** Entrada gradual sem estalo: a primeira amostra é 0. */
export function fadeIn(audio: Stereo, seconds: number): void {
  const n = Math.max(1, Math.round(seconds * audio.rate))
  for (const data of audio.channels) for (let i = 0; i < Math.min(n, data.length); i++) data[i] *= raisedCosine(i, n)
}

/** Saída gradual sem estalo: a última amostra é 0. */
export function fadeOut(audio: Stereo, seconds: number): void {
  const n = Math.max(1, Math.round(seconds * audio.rate))
  for (const data of audio.channels) {
    for (let i = 0; i < Math.min(n, data.length); i++) data[data.length - 1 - i] *= raisedCosine(i, n)
  }
}

/** Multiplica cada amostra por `gain(t)` (t em segundos). */
export function shape(audio: Stereo, gain: (t: number) => number): void {
  const [left, right] = audio.channels
  for (let n = 0; n < left.length; n++) {
    const g = gain(n / audio.rate)
    left[n] *= g
    right[n] *= g
  }
}

export function peakOf(audio: Stereo): number {
  let peak = 0
  for (const data of audio.channels) for (const v of data) peak = Math.max(peak, Math.abs(v))
  return peak
}

/** RMS dos dois canais juntos. */
export function rmsOf(audio: Stereo): number {
  let sum = 0
  let count = 0
  for (const data of audio.channels) {
    for (const v of data) sum += v * v
    count += data.length
  }
  return count > 0 ? Math.sqrt(sum / count) : 0
}

export function scale(audio: Stereo, gain: number): void {
  for (const data of audio.channels) for (let i = 0; i < data.length; i++) data[i] *= gain
}

/**
 * Leva o som a `lufs` (BS.1770, a mesma medição do "Nivelar o volume das músicas"), sem deixar o
 * pico de amostra passar de `ceilingDb`: um som muito "pontudo" fica abaixo do alvo, nunca acima do teto.
 */
export function normalizeLoudness(audio: Stereo, lufs: number, ceilingDb: number): void {
  const peak = peakOf(audio)
  if (!(peak > 0)) return
  const measured = measureLoudness(audio.channels, audio.rate).lufs
  const toTarget = measured === null ? Number.POSITIVE_INFINITY : 10 ** ((lufs - measured) / 20)
  scale(audio, Math.min(toTarget, 10 ** (ceilingDb / 20) / peak))
}
