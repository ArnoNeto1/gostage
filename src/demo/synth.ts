import { encodeWav } from '../audio/wav'

// Sons da demo, sintetizados offline (OfflineAudioContext → WAV). Nada vem de arquivo:
// a demo funciona sem internet e sai idêntica toda vez (ruído com semente fixa).

const SAMPLE_RATE = 44100
const TARGET_PEAK = 0.7 // ≈ −3 dBFS
const EDGE_FADE = 0.005

const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12)

/** mulberry32: pseudoaleatório com semente. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function offline(seconds: number): OfflineAudioContext {
  return new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(seconds * SAMPLE_RATE), sampleRate: SAMPLE_RATE })
}

function noiseBuffer(ctx: BaseAudioContext, seconds: number, rand: () => number): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = rand() * 2 - 1
  return buffer
}

/** Normaliza o pico, suaviza as bordas (sem clique no início/fim do arquivo) e vira WAV. */
async function finish(ctx: OfflineAudioContext): Promise<Blob> {
  const buffer = await ctx.startRendering()
  let peak = 0
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    for (const sample of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(sample))
  }
  const gain = peak > 0 ? TARGET_PEAK / peak : 1
  const edge = Math.floor(EDGE_FADE * buffer.sampleRate)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < data.length; i++) {
      const ramp = Math.min(1, i / edge, (data.length - 1 - i) / edge)
      data[i] *= gain * ramp
    }
  }
  return encodeWav(buffer)
}

function masterBus(ctx: BaseAudioContext): AudioNode {
  const glue = new DynamicsCompressorNode(ctx, { threshold: -14, knee: 8, ratio: 3, attack: 0.01, release: 0.25 })
  glue.connect(ctx.destination)
  return glue
}

// ---------------------------------------------------------------------------
// Instrumentos
// ---------------------------------------------------------------------------

/** Acorde de "cordas sintéticas": serras desafinadas abertas em estéreo, filtradas e com ataque lento. */
function padChord(ctx: BaseAudioContext, out: AudioNode, notes: readonly number[], at: number, length: number, level: number): void {
  const filter = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 1500, Q: 0.4 })
  const env = new GainNode(ctx, { gain: 0 })
  filter.connect(env).connect(out)
  const end = at + length + 0.7
  env.gain.setValueAtTime(0, at)
  env.gain.linearRampToValueAtTime(level, at + 0.35)
  env.gain.setValueAtTime(level, at + length)
  env.gain.linearRampToValueAtTime(0, end)
  for (const [detune, pan] of [[-7, -0.4], [7, 0.4]] as const) {
    const panner = new StereoPannerNode(ctx, { pan })
    panner.connect(filter)
    for (const note of notes) {
      const osc = new OscillatorNode(ctx, { type: 'sawtooth', frequency: hz(note), detune })
      osc.connect(panner)
      osc.start(at)
      osc.stop(end)
    }
  }
}

function pluck(ctx: BaseAudioContext, out: AudioNode, note: number, at: number, length: number, level: number, type: OscillatorType): void {
  const osc = new OscillatorNode(ctx, { type, frequency: hz(note) })
  const env = new GainNode(ctx, { gain: 0 })
  osc.connect(env).connect(out)
  env.gain.setValueAtTime(0, at)
  env.gain.linearRampToValueAtTime(level, at + 0.008)
  env.gain.setTargetAtTime(level * 0.45, at + 0.008, 0.12)
  env.gain.setTargetAtTime(0, at + length * 0.9, 0.04)
  osc.start(at)
  osc.stop(at + length + 0.3)
}

/** Eco para o arpejo (envio). */
function echoSend(ctx: BaseAudioContext, out: AudioNode, time: number): AudioNode {
  const input = new GainNode(ctx)
  const delay = new DelayNode(ctx, { delayTime: time, maxDelayTime: 2 })
  const tone = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 2400 })
  const feedback = new GainNode(ctx, { gain: 0.32 })
  const wet = new GainNode(ctx, { gain: 0.35 })
  input.connect(out)
  input.connect(delay)
  delay.connect(tone).connect(feedback).connect(delay)
  tone.connect(wet).connect(out)
  return input
}

function kick(ctx: BaseAudioContext, out: AudioNode, at: number, level: number): void {
  const osc = new OscillatorNode(ctx, { type: 'sine', frequency: 150 })
  const env = new GainNode(ctx, { gain: 0 })
  osc.connect(env).connect(out)
  osc.frequency.setValueAtTime(150, at)
  osc.frequency.exponentialRampToValueAtTime(45, at + 0.12)
  env.gain.setValueAtTime(0, at)
  env.gain.linearRampToValueAtTime(level, at + 0.003)
  env.gain.setTargetAtTime(0, at + 0.03, 0.08)
  osc.start(at)
  osc.stop(at + 0.6)
}

interface NoiseHit {
  type: BiquadFilterType
  frequency: number
  Q: number
  level: number
  /** Tempo até sumir (s). */
  decay: number
  pan: number
}

function noiseHit(ctx: BaseAudioContext, out: AudioNode, noise: AudioBuffer, at: number, hit: NoiseHit, rand: () => number): void {
  const src = new AudioBufferSourceNode(ctx, { buffer: noise, loop: true })
  const filter = new BiquadFilterNode(ctx, { type: hit.type, frequency: hit.frequency, Q: hit.Q })
  const env = new GainNode(ctx, { gain: 0 })
  const panner = new StereoPannerNode(ctx, { pan: hit.pan })
  src.connect(filter).connect(env).connect(panner).connect(out)
  env.gain.setValueAtTime(0, at)
  env.gain.linearRampToValueAtTime(hit.level, at + 0.002)
  env.gain.setTargetAtTime(0, at + 0.004, hit.decay / 4)
  src.start(at, rand() * noise.duration)
  src.stop(at + hit.decay * 1.5 + 0.05)
}

// ---------------------------------------------------------------------------
// Trilhas
// ---------------------------------------------------------------------------

interface TrackPlan {
  bpm: number
  bars: number
  /** Tônica (MIDI). */
  root: number
  /** Um acorde por compasso, em semitons acima da tônica (repete em ciclo). */
  chords: readonly (readonly number[])[]
  drums: 'none' | 'full'
  /** Termina num acorde final (false = textura contínua, boa para loop). */
  ending: boolean
  seed: number
}

const ENDING_SECONDS = 4.5

async function renderTrack(plan: TrackPlan): Promise<Blob> {
  const beat = 60 / plan.bpm
  const bar = beat * 4
  const body = plan.bars * bar
  const ctx = offline(body + (plan.ending ? ENDING_SECONDS : 0))
  const rand = seeded(plan.seed)
  const out = masterBus(ctx)
  const echo = echoSend(ctx, out, beat * 0.75)
  const noise = noiseBuffer(ctx, 1, rand)

  for (let b = 0; b < plan.bars; b++) {
    const t = b * bar
    const chord = plan.chords[b % plan.chords.length]
    padChord(ctx, out, chord.map((n) => plan.root + n), t, bar, 0.045)
    // Arpejo em colcheias, uma oitava acima.
    for (let i = 0; i < 8; i++) {
      const note = plan.root + 12 + chord[[0, 1, 2, 1, 0, 1, 2, 1][i]]
      pluck(ctx, echo, note, t + i * (beat / 2), beat / 2, 0.06, 'triangle')
    }
    const bassNote = plan.root - 24 + chord[0]
    if (plan.drums === 'none') {
      pluck(ctx, out, bassNote, t, bar, 0.2, 'triangle')
      continue
    }
    for (const [step, length] of [[0, 1.5], [1.5, 0.5], [2, 1], [3, 1]] as const) {
      pluck(ctx, out, bassNote, t + step * beat, length * beat, 0.24, 'triangle')
    }
    kick(ctx, out, t, 0.55)
    kick(ctx, out, t + 2 * beat, 0.5)
    if (b % 2 === 1) kick(ctx, out, t + 2.5 * beat, 0.35)
    for (const step of [1, 3]) {
      noiseHit(ctx, out, noise, t + step * beat, { type: 'bandpass', frequency: 1800, Q: 0.8, level: 0.28, decay: 0.2, pan: 0 }, rand)
    }
    for (let i = 0; i < 8; i++) {
      const level = i % 2 === 0 ? 0.07 : 0.045
      noiseHit(ctx, out, noise, t + i * (beat / 2), { type: 'highpass', frequency: 7500, Q: 0.7, level, decay: 0.06, pan: 0.25 }, rand)
    }
  }

  if (plan.ending) {
    const notes = [0, 4, 7, 12].map((n) => plan.root + n)
    padChord(ctx, out, notes, body, ENDING_SECONDS - 1.2, 0.05)
    pluck(ctx, out, plan.root - 24, body, ENDING_SECONDS - 1, 0.24, 'triangle')
    if (plan.drums === 'full') kick(ctx, out, body, 0.55)
  }
  return finish(ctx)
}

const I = [0, 4, 7]
const IV = [5, 9, 12]
const V = [7, 11, 14]
const VI = [9, 12, 16]

/** Processional em Ré maior, 92 BPM (≈ 46 s, com final). */
export const renderEntrada = (): Promise<Blob> =>
  renderTrack({ bpm: 92, bars: 16, root: 62, chords: [I, V, VI, IV], drums: 'full', ending: true, seed: 1 })

/** Fundo suave em Fá maior, 76 BPM, sem bateria e sem final: feito para loop (≈ 32 s). */
export const renderFundo = (): Promise<Blob> =>
  renderTrack({ bpm: 76, bars: 10, root: 65, chords: [I, VI, IV, V], drums: 'none', ending: false, seed: 2 })

/** Encerramento animado em Sol maior, 120 BPM (≈ 52 s, com final). */
export const renderEncerramento = (): Promise<Blob> =>
  renderTrack({ bpm: 120, bars: 24, root: 67, chords: [I, IV, VI, V], drums: 'full', ending: true, seed: 3 })

// ---------------------------------------------------------------------------
// Efeitos
// ---------------------------------------------------------------------------

/** Plateia: ~28 pessoas batendo palmas cada uma no seu ritmo, com "ar" de salão por baixo (7 s). */
export async function renderAplausos(): Promise<Blob> {
  const seconds = 7
  const ctx = offline(seconds)
  const rand = seeded(11)
  const out = new GainNode(ctx)
  out.connect(ctx.destination)
  const noise = noiseBuffer(ctx, 2, rand)

  for (let person = 0; person < 28; person++) {
    const rate = 3.2 + rand() * 1.8
    const pan = rand() * 1.6 - 0.8
    const center = 900 + rand() * 1600
    const stop = seconds - 1.3 - rand() * 2
    for (let t = rand() * 0.5; t < stop; t += (0.85 + rand() * 0.3) / rate) {
      const swell = Math.min(1, t / 0.8, (stop - t) / 1.2)
      const hit = { type: 'bandpass', frequency: center, Q: 1.4, level: 0.12 * swell * (0.7 + rand() * 0.6), decay: 0.06 + rand() * 0.04, pan } as const
      noiseHit(ctx, out, noise, t, hit, rand)
    }
  }

  const air = new AudioBufferSourceNode(ctx, { buffer: noise, loop: true })
  const airTone = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 1200, Q: 0.5 })
  const airLevel = new GainNode(ctx, { gain: 0 })
  air.connect(airTone).connect(airLevel).connect(out)
  airLevel.gain.setValueAtTime(0, 0)
  airLevel.gain.linearRampToValueAtTime(0.05, 0.8)
  airLevel.gain.setValueAtTime(0.05, seconds - 3)
  airLevel.gain.linearRampToValueAtTime(0, seconds - 0.3)
  air.start(0)
  air.stop(seconds)
  return finish(ctx)
}

function brass(ctx: BaseAudioContext, out: AudioNode, note: number, at: number, length: number, level: number, pan: number): void {
  const filter = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 500, Q: 1.2 })
  const env = new GainNode(ctx, { gain: 0 })
  const panner = new StereoPannerNode(ctx, { pan })
  filter.connect(env).connect(panner).connect(out)
  // Sopro: o filtro abre rápido no ataque e assenta.
  filter.frequency.setValueAtTime(500, at)
  filter.frequency.linearRampToValueAtTime(3200, at + 0.06)
  filter.frequency.setTargetAtTime(1800, at + 0.06, 0.15)
  env.gain.setValueAtTime(0, at)
  env.gain.linearRampToValueAtTime(level, at + 0.035)
  env.gain.setValueAtTime(level, at + length)
  env.gain.linearRampToValueAtTime(0, at + length + 0.15)
  for (const detune of [-5, 5]) {
    const osc = new OscillatorNode(ctx, { type: 'sawtooth', frequency: hz(note), detune })
    if (length > 0.4) {
      // Vibrato que entra devagar nas notas longas.
      const lfo = new OscillatorNode(ctx, { frequency: 5.5 })
      const depth = new GainNode(ctx, { gain: 0 })
      lfo.connect(depth).connect(osc.detune)
      depth.gain.setValueAtTime(0, at)
      depth.gain.linearRampToValueAtTime(12, at + 0.6)
      lfo.start(at)
      lfo.stop(at + length + 0.2)
    }
    osc.connect(filter)
    osc.start(at)
    osc.stop(at + length + 0.2)
  }
}

function timpani(ctx: BaseAudioContext, out: AudioNode, note: number, at: number, level: number, decay: number): void {
  const f = hz(note)
  for (const [ratio, part] of [[1, 1], [1.5, 0.35]] as const) {
    const osc = new OscillatorNode(ctx, { type: 'sine', frequency: f * ratio * 1.04 })
    const env = new GainNode(ctx, { gain: 0 })
    osc.connect(env).connect(out)
    osc.frequency.setValueAtTime(f * ratio * 1.04, at)
    osc.frequency.exponentialRampToValueAtTime(f * ratio, at + 0.06)
    env.gain.setValueAtTime(0, at)
    env.gain.linearRampToValueAtTime(level * part, at + 0.004)
    env.gain.setTargetAtTime(0, at + 0.01, decay / 4)
    osc.start(at)
    osc.stop(at + decay * 1.5)
  }
}

/** Fanfarra de metais em Dó maior com tímpanos e prato (5 s). */
export async function renderFanfarra(): Promise<Blob> {
  const seconds = 5
  const ctx = offline(seconds)
  const rand = seeded(21)
  const out = masterBus(ctx)
  const noise = noiseBuffer(ctx, 2, rand)

  const melody: readonly (readonly [note: number, at: number, length: number])[] = [
    [67, 0, 0.13],
    [67, 0.17, 0.13],
    [67, 0.34, 0.13],
    [72, 0.51, 0.42],
    [76, 1.0, 0.2],
    [79, 1.24, 0.2],
  ]
  for (const [note, at, length] of melody) {
    brass(ctx, out, note, at, length, 0.09, -0.15)
    brass(ctx, out, note - 12, at, length, 0.06, 0.15)
  }
  const chord: readonly (readonly [note: number, pan: number])[] = [[60, -0.3], [67, 0.3], [72, -0.1], [76, 0.1]]
  for (const [note, pan] of chord) brass(ctx, out, note, 1.5, 2.1, 0.07, pan)

  timpani(ctx, out, 43, 0.51, 0.5, 0.9)
  timpani(ctx, out, 36, 1.5, 0.6, 2.2)
  noiseHit(ctx, out, noise, 1.5, { type: 'highpass', frequency: 6000, Q: 0.5, level: 0.09, decay: 2.6, pan: 0 }, rand)
  return finish(ctx)
}

/** Parciais do sino de Risset: [razão, desvio em Hz, amplitude, duração relativa]. */
const BELL_PARTIALS: readonly (readonly [ratio: number, offset: number, amp: number, duration: number])[] = [
  [0.56, 0, 1, 1],
  [0.56, 1, 0.67, 0.9],
  [0.92, 0, 1, 0.65],
  [0.92, 1.7, 1.8, 0.55],
  [1.19, 0, 2.67, 0.325],
  [1.7, 0, 1.67, 0.35],
  [2, 0, 1.46, 0.25],
  [2.74, 0, 1.33, 0.2],
  [3, 0, 1.33, 0.15],
  [3.76, 0, 1, 0.1],
  [4.07, 0, 1.33, 0.075],
]

function bellStrike(ctx: BaseAudioContext, out: AudioNode, base: number, at: number, ring: number, pan: number): void {
  const panner = new StereoPannerNode(ctx, { pan })
  panner.connect(out)
  for (const [ratio, offset, amp, duration] of BELL_PARTIALS) {
    const osc = new OscillatorNode(ctx, { type: 'sine', frequency: base * ratio + offset })
    const env = new GainNode(ctx, { gain: 0 })
    osc.connect(env).connect(panner)
    const length = ring * duration
    env.gain.setValueAtTime(0, at)
    env.gain.linearRampToValueAtTime(0.05 * amp, at + 0.002)
    env.gain.setTargetAtTime(0, at + 0.002, length / 6.9)
    osc.start(at)
    osc.stop(at + length)
  }
}

/** Sino de aviso em duas batidas, "ding-dong" descendo uma terça (6 s). */
export async function renderSino(): Promise<Blob> {
  const seconds = 6
  const ctx = offline(seconds)
  const out = masterBus(ctx)
  bellStrike(ctx, out, 880, 0, 5, -0.15)
  bellStrike(ctx, out, 698.5, 0.9, 5, 0.15)
  return finish(ctx)
}
