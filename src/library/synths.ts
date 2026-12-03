import {
  addDoublet,
  addMode,
  addNoiseBurst,
  addResonance,
  applyFilter,
  bandPass,
  fadeIn,
  fadeOut,
  highPass,
  lowPass,
  normalizeLoudness,
  pinkNoise,
  raisedCosine,
  rmsOf,
  scale,
  seeded,
  shape,
  silence,
  type Stereo,
} from './dsp'

// Sons sintetizados da biblioteca. Cada receita devolve o som pronto: estéreo, 48 kHz, com entrada e
// saída graduais (a primeira e a última amostra são 0) e no nível da biblioteca. Determinísticos: o
// ruído sai de semente fixa, então o mesmo som sai igual toda vez, no navegador e nos testes.

/** Nível dos efeitos (LUFS, BS.1770): todos igualmente fortes, um pouco abaixo das músicas niveladas (−16). */
export const LIBRARY_LUFS = -18
/** Teto do pico de amostra dos efeitos (dBFS): o WAV de 16 bits fica abaixo de −1 dBFS com folga. */
export const LIBRARY_CEILING_DB = -1.5
/** Nível dos sinais de passagem de som (dBFS): o seno no pico, o ruído rosa no RMS. */
export const ALIGNMENT_DBFS = -18

export type SynthId = 'sino' | 'gongo' | 'campainha' | 'ding' | 'contagem' | 'buzina' | 'tom-1khz' | 'ruido-rosa'

const dbToGain = (db: number): number => 10 ** (db / 20)

/** Entrada e saída graduais e o nível da biblioteca (nessa ordem: a medição vê o som final). */
function finish(audio: Stereo, fadeInSeconds: number, fadeOutSeconds: number): Stereo {
  fadeIn(audio, fadeInSeconds)
  fadeOut(audio, fadeOutSeconds)
  normalizeLoudness(audio, LIBRARY_LUFS, LIBRARY_CEILING_DB)
  return audio
}

/**
 * Parciais de um sino de bronze, em razão da prima (escala de sino de igreja): [razão, amplitude,
 * T60 (s), batimento (Hz), pan]. Bordão, prima, terça menor (a "cor" de sino), quinta, nominal e os
 * agudos, que somem antes.
 */
const BELL: readonly (readonly [number, number, number, number, number])[] = [
  [0.5, 0.45, 6.5, 0.7, 0],
  [1, 0.4, 5, 0.9, -0.15],
  [1.183, 0.6, 4.2, 1.6, 0.2],
  [1.506, 0.18, 2.8, 0, -0.25],
  [2, 1, 3.6, 1.1, 0.05],
  [2.514, 0.32, 1.8, 0, -0.3],
  [2.662, 0.2, 1.6, 2.1, 0.3],
  [3.011, 0.25, 1.4, 0, -0.2],
  [4.166, 0.2, 0.9, 0, 0.25],
  [5.433, 0.1, 0.6, 0, -0.15],
  [6.796, 0.06, 0.42, 0, 0.15],
  [8.215, 0.035, 0.3, 0, 0],
]

/** Sino de bronze em Dó 5, uma badalada (4 s). */
function sino(): Stereo {
  const audio = silence(4)
  const prime = 523.25
  const random = seeded(101)
  for (const [ratio, amp, t60, beat, pan] of BELL) {
    // Fases sorteadas: as parciais não chegam ao pico juntas e sobra nível para o corpo do som.
    addDoublet(audio, { freq: prime * ratio, amp, t60, pan, phase: random() * 2 * Math.PI }, beat)
  }
  // O badalo no bronze: um "tim" curto e agudo por cima.
  addNoiseBurst(audio, { level: 0.12, t60: 0.04, filter: bandPass(3500, 0.7) }, random)
  return finish(audio, 0.0015, 0.9)
}

/** Gongo grave em Ré 2 (6 s): parciais inarmônicas que "florescem" depois do golpe e um chiado metálico. */
function gongo(): Stereo {
  const audio = silence(6)
  const random = seeded(202)
  const base = 73.42
  // Modos graves de um prato abaulado; acima deles, cada parcial de 6% a 9,5% acima da anterior.
  const ratios = [1, 1.43, 1.83, 2.17, 2.62, 2.98, 3.46, 3.87, 4.39, 4.92, 5.37, 5.96]
  while (ratios[ratios.length - 1] < 56) ratios.push(ratios[ratios.length - 1] * (1.06 + random() * 0.035))
  ratios.forEach((ratio, k) => {
    const freq = base * ratio
    const mode = {
      freq,
      amp: (0.7 + random() * 0.6) / (1 + k / 4) ** 0.9,
      t60: 2.4 + 9 / (1 + k / 6),
      pan: (random() * 2 - 1) * 0.6,
      phase: random() * 2 * Math.PI,
      // Acima de 300 Hz a energia chega depois do golpe (o "uóm" do gongo), mais tarde quanto mais agudo.
      bloom: freq > 300 ? 0.05 + 0.25 * Math.min(1, (freq - 300) / 1500) : 0,
    }
    addDoublet(audio, mode, 0.2 + random() * 1.6)
  })
  // A baqueta: um "tum" grave, o corpo do golpe e o contato.
  addMode(audio, { freq: base * 0.92, amp: 0.35, t60: 0.25 })
  addNoiseBurst(audio, { level: 0.3, t60: 0.08, filter: lowPass(400, 0.7) }, random)
  addNoiseBurst(audio, { level: 0.08, t60: 0.04, filter: bandPass(1200, 0.8) }, random)
  // O chiado metálico que cresce depois do golpe, largo no estéreo.
  addNoiseBurst(audio, { level: 0.15, rise: 0.35, t60: 3, filter: bandPass(4000, 0.5), wide: true }, random)
  return finish(audio, 0.002, 1.8)
}

/** Modos da cúpula de uma campainha elétrica: [Hz, amplitude, T60 (s), pan]. */
const SCHOOL_BELL: readonly (readonly [number, number, number, number])[] = [
  [520, 0.15, 0.6, 0],
  [1080, 1, 1.4, -0.1],
  [2630, 0.55, 0.9, 0.2],
  [3010, 0.4, 0.8, -0.2],
  [4470, 0.3, 0.5, 0.15],
  [5910, 0.16, 0.35, -0.15],
  [7380, 0.08, 0.25, 0],
]

/** Campainha de escola (3 s): martelo batendo ~21 vezes por segundo na cúpula; depois ela soa sozinha. */
function campainha(): Stereo {
  const audio = silence(3)
  const random = seeded(303)
  const excitation = new Float32Array(audio.channels[0].length)
  const pulse = 8 // ~0,17 ms: martelo duro, o golpe tem agudos
  for (let t = 0; t < 2.55; t += (0.96 + random() * 0.08) / 21) {
    const at = Math.round(t * audio.rate)
    const force = 0.88 + random() * 0.24
    for (let i = 0; i < pulse; i++) excitation[at + i] += force * Math.sin((Math.PI * (i + 0.5)) / pulse)
    // O "tique" do martelo no metal.
    addNoiseBurst(audio, { at: t, level: 0.05 * force, t60: 0.008, filter: bandPass(6000, 1) }, random)
  }
  for (const [freq, amp, t60, pan] of SCHOOL_BELL) addResonance(audio, excitation, { freq, amp, t60, pan })
  return finish(audio, 0.001, 0.35)
}

/** "Ding" de vibrafone em Dó 6 (1,5 s): fundamental que respira, oitava suave e o 4º harmônico da lâmina. */
function ding(): Stereo {
  const audio = silence(1.5)
  const f = 1046.5
  addMode(audio, { freq: f - 0.4, amp: 0.85, t60: 2.6 })
  addMode(audio, { freq: f + 0.4, amp: 0.15, t60: 2.6 })
  addMode(audio, { freq: f * 2, amp: 0.1, t60: 1.4, pan: -0.15 })
  addMode(audio, { freq: f * 3.99, amp: 0.2, t60: 0.7, pan: 0.15 })
  addMode(audio, { freq: f * 9.87, amp: 0.05, t60: 0.18 })
  // A baqueta na lâmina.
  addNoiseBurst(audio, { level: 0.03, t60: 0.007, filter: bandPass(5000, 0.8) }, seeded(404))
  return finish(audio, 0.0015, 0.5)
}

/** Bipe: seno com um pouco de 2º e 3º harmônicos (soa em caixa pequena), subida e descida em cosseno. */
function addBeep(audio: Stereo, at: number, length: number, freq: number, release: number): void {
  const [left, right] = audio.channels
  const start = Math.round(at * audio.rate)
  const frames = Math.min(left.length - start, Math.round(length * audio.rate))
  const attack = Math.round(0.004 * audio.rate)
  const fall = Math.round(release * audio.rate)
  const w = (2 * Math.PI * freq) / audio.rate
  for (let i = 0; i < frames; i++) {
    const env = Math.min(raisedCosine(i, attack), raisedCosine(frames - 1 - i, fall))
    const value = env * (Math.sin(w * i) + 0.06 * Math.sin(2 * w * i) + 0.03 * Math.sin(3 * w * i))
    left[start + i] += value
    right[start + i] += value
  }
}

/** Contagem (4 s): três bipes curtos em Lá 5 e um longo uma oitava acima, um por segundo. */
function contagem(): Stereo {
  const audio = silence(4)
  for (const at of [0, 1, 2]) addBeep(audio, at, 0.16, 880, 0.012)
  addBeep(audio, 3, 1, 1760, 0.04)
  return finish(audio, 0.001, 0.001)
}

/** Buzina de erro (1 s): dois pulsos graves em trítono (Fá♯ 2 e Dó 3), ásperos, abafados acima de ~2,4 kHz. */
function buzina(): Stereo {
  const audio = silence(1)
  for (const [fundamental, pan] of [
    [92.5, -0.12],
    [130.81, 0.12],
  ] as const) {
    // Pulso de 30%: harmônicos pares e ímpares em fase (cosseno), o que dá o "zumbido" de buzina.
    for (let k = 1; fundamental * k < 9000; k++) {
      const freq = fundamental * k
      const amp = (Math.abs(Math.sin(Math.PI * k * 0.3)) / k) * (1 / Math.sqrt(1 + (freq / 2400) ** 4))
      addMode(audio, { freq, amp, t60: Number.POSITIVE_INFINITY, pan, phase: Math.PI / 2 })
    }
  }
  // Ataque de 8 ms, cai 1,5 dB enquanto soa e sai em 80 ms.
  shape(audio, (t) => Math.min(raisedCosine(t, 0.008), raisedCosine(1 - t, 0.08)) * dbToGain(-1.5 * t))
  return finish(audio, 0.001, 0.001)
}

/** Tom de 1 kHz a −18 dBFS de pico (10 s), igual nos dois canais: o nível de alinhamento da mesa. */
function tom1khz(): Stereo {
  const audio = silence(10)
  const [left, right] = audio.channels
  const level = dbToGain(ALIGNMENT_DBFS)
  const period = audio.rate / 1000 // 48 amostras: o seno se repete exato
  for (let n = 0; n < left.length; n++) {
    const value = level * Math.sin((2 * Math.PI * (n % period)) / period)
    left[n] = value
    right[n] = value
  }
  fadeIn(audio, 0.01)
  fadeOut(audio, 0.01)
  return audio
}

/** Ruído rosa a −18 dBFS RMS (10 s), igual nos dois canais, sem nada abaixo de 20 Hz. */
function ruidoRosa(): Stereo {
  const audio = silence(10)
  const [left, right] = audio.channels
  const pink = pinkNoise(left.length, seeded(606))
  // Abaixo de 20 Hz só gastaria a potência das caixas.
  applyFilter(pink, highPass(20, Math.SQRT1_2, audio.rate))
  left.set(pink)
  right.set(pink)
  fadeIn(audio, 0.05)
  fadeOut(audio, 0.05)
  scale(audio, dbToGain(ALIGNMENT_DBFS) / rmsOf(audio))
  return audio
}

/** As receitas, pelo id do som no catálogo. */
export const SYNTHS: Readonly<Record<SynthId, () => Stereo>> = {
  sino,
  gongo,
  campainha,
  ding,
  contagem,
  buzina,
  'tom-1khz': tom1khz,
  'ruido-rosa': ruidoRosa,
}

export const isSynthId = (value: string): value is SynthId => Object.hasOwn(SYNTHS, value)
