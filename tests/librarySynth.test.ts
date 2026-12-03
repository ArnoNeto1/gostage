import { describe, expect, it } from 'vitest'
import { measureLoudness } from '../src/audio/loudness'
import { LIBRARY_SOUNDS } from '../src/library/catalog'
import { SYNTH_RATE, peakOf, pinkNoise, rmsOf, seeded, whiteNoise, type Stereo } from '../src/library/dsp'
import { renderSynth } from '../src/library/libraryAudio'
import { ALIGNMENT_DBFS, LIBRARY_CEILING_DB, LIBRARY_LUFS, SYNTHS, type SynthId } from '../src/library/synths'

const db = (value: number): number => 20 * Math.log10(value)
const IDS = Object.keys(SYNTHS) as SynthId[]
/** Sinais de passagem de som: nível absoluto, fora do nível dos efeitos. */
const ALIGNMENT: readonly SynthId[] = ['tom-1khz', 'ruido-rosa']

/** Cada som é gerado uma vez para o arquivo de teste inteiro. */
const rendered = new Map<SynthId, Stereo>()
function render(id: SynthId): Stereo {
  let audio = rendered.get(id)
  if (!audio) {
    audio = SYNTHS[id]()
    rendered.set(id, audio)
  }
  return audio
}

/** FFT complexa no lugar (raiz 2, iterativa). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size / 2
    const step = (-2 * Math.PI) / size
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = Math.cos(step * k)
        const wi = Math.sin(step * k)
        const a = start + k
        const b = a + half
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
}

const OCTAVES = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]

/**
 * Potência (dB) de cada oitava [c/√2, c·√2): média dos espectros de trechos com janela de Hann
 * (Welch), somando as raias de cada banda. Fora o primeiro e o último meio segundo (entrada e saída).
 */
function octaveLevels(signal: Float32Array, size = 16_384): number[] {
  const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size))
  const power = new Float64Array(size / 2)
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  for (let start = SYNTH_RATE / 2; start + size <= signal.length - SYNTH_RATE / 2; start += size / 2) {
    for (let i = 0; i < size; i++) {
      re[i] = signal[start + i] * window[i]
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k < size / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k]
  }
  const binHz = SYNTH_RATE / size
  return OCTAVES.map((center) => {
    let sum = 0
    for (let k = Math.ceil(center / Math.SQRT2 / binHz); k < (center * Math.SQRT2) / binHz; k++) sum += power[k]
    return 10 * Math.log10(sum)
  })
}

/** Inclinação (dB por oitava) da reta que passa pelas potências das bandas, e o maior desvio dela. */
function bandSlope(signal: Float32Array): { slope: number; worst: number } {
  const levels = octaveLevels(signal)
  const xs = OCTAVES.map((_, i) => i)
  const mx = xs.reduce((a, b) => a + b) / xs.length
  const my = levels.reduce((a, b) => a + b) / levels.length
  let num = 0
  let den = 0
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (levels[i] - my)
    den += (xs[i] - mx) ** 2
  }
  const slope = num / den
  const worst = Math.max(...levels.map((level, i) => Math.abs(level - (my + slope * (xs[i] - mx)))))
  return { slope, worst }
}

describe('sons sintetizados da biblioteca', () => {
  it.each(IDS)('%s: estéreo 48 kHz, com a duração do catálogo, sem NaN e com o pico abaixo de −1 dBFS', (id) => {
    const audio = render(id)
    const [left, right] = audio.channels
    expect(audio.rate).toBe(48_000)
    expect(right.length).toBe(left.length)
    const entry = LIBRARY_SOUNDS.find((sound) => sound.id === id)
    expect(entry, 'som no catálogo').toBeDefined()
    expect(left.length).toBe(Math.round((entry?.duration ?? 0) * 48_000))
    for (const channel of audio.channels) expect(channel.every(Number.isFinite)).toBe(true)
    expect(db(peakOf(audio))).toBeLessThan(-1)
    expect(peakOf(audio)).toBeGreaterThan(0)
  })

  it.each(IDS)('%s: começa e termina em zero, sem degrau (entrada e saída graduais, sem estalo)', (id) => {
    const audio = render(id)
    const peak = peakOf(audio)
    for (const channel of audio.channels) {
      expect(Math.abs(channel[0])).toBe(0)
      expect(Math.abs(channel[channel.length - 1])).toBe(0)
      // Meio milissegundo de cada ponta: nada perto do pico (subida e descida em cosseno).
      const edge = 24
      const head = Math.max(...Array.from(channel.subarray(0, edge), Math.abs))
      const tail = Math.max(...Array.from(channel.subarray(channel.length - edge), Math.abs))
      expect(head, 'entrada').toBeLessThan(0.3 * peak)
      expect(tail, 'saída').toBeLessThan(0.3 * peak)
      // Nenhuma amostra pula mais que 1/4 da escala cheia de uma para a outra.
      let jump = 0
      for (let i = 1; i < channel.length; i++) jump = Math.max(jump, Math.abs(channel[i] - channel[i - 1]))
      expect(jump).toBeLessThan(0.25)
    }
  })

  it('são determinísticos: gerar de novo dá as mesmas amostras', () => {
    for (const id of ['sino', 'gongo', 'campainha', 'ruido-rosa'] as const) {
      const again = SYNTHS[id]()
      expect(again.channels[0], id).toEqual(render(id).channels[0])
      expect(again.channels[1], id).toEqual(render(id).channels[1])
    }
  })

  it('efeitos no nível da biblioteca: −18 LUFS, ou o pico no teto de −1,5 dBFS (som muito pontudo)', () => {
    for (const id of IDS.filter((item) => !ALIGNMENT.includes(item))) {
      const audio = render(id)
      const lufs = measureLoudness(audio.channels, audio.rate).lufs ?? Number.NaN
      const peak = db(peakOf(audio))
      expect(lufs, id).toBeLessThanOrEqual(LIBRARY_LUFS + 0.05)
      if (lufs < LIBRARY_LUFS - 0.05) expect(peak, id).toBeCloseTo(LIBRARY_CEILING_DB, 2)
      // Nenhum fica muito abaixo dos outros.
      expect(lufs, id).toBeGreaterThan(LIBRARY_LUFS - 3)
    }
  })

  it('o WAV gravado é PCM 16 bits, 2 canais, 48 kHz, do tamanho do som, e o pico segue abaixo de −1 dBFS', async () => {
    const { blob, duration } = await renderSynth('ding')
    const bytes = new DataView(await blob.arrayBuffer())
    expect(blob.type).toBe('audio/wav')
    expect(duration).toBe(1.5)
    expect(bytes.getUint16(20, true)).toBe(1) // PCM
    expect(bytes.getUint16(22, true)).toBe(2)
    expect(bytes.getUint32(24, true)).toBe(48_000)
    expect(bytes.getUint16(34, true)).toBe(16)
    expect(blob.size).toBe(44 + 1.5 * 48_000 * 4)
    let peak = 0
    for (let offset = 44; offset < blob.size; offset += 2) peak = Math.max(peak, Math.abs(bytes.getInt16(offset, true)))
    expect(db(peak / 32768)).toBeLessThan(-1)
  })
})

describe('sinais de passagem de som', () => {
  it('tom de 1 kHz: seno a −18 dBFS de pico, igual nos dois canais, com 1000 ciclos por segundo', () => {
    const audio = render('tom-1khz')
    const [left, right] = audio.channels
    expect(db(peakOf(audio))).toBeCloseTo(ALIGNMENT_DBFS, 2)
    expect(right).toEqual(left)
    let crossings = 0
    for (let i = 1; i < left.length; i++) if (left[i - 1] < 0 && left[i] >= 0) crossings++
    expect(crossings).toBeGreaterThanOrEqual(9999)
    expect(crossings).toBeLessThanOrEqual(10_000)
  })

  it('ruído rosa: −18 dBFS RMS, igual nos dois canais, densidade caindo 3 dB por oitava (teste por bandas)', () => {
    const audio = render('ruido-rosa')
    expect(db(rmsOf(audio))).toBeCloseTo(ALIGNMENT_DBFS, 2)
    expect(audio.channels[1]).toEqual(audio.channels[0])
    // Bandas de uma oitava têm largura proporcional à frequência: no rosa, todas com a mesma potência
    // (a densidade cai 3 dB a cada oitava, a largura dobra, e uma coisa compensa a outra).
    const { slope, worst } = bandSlope(audio.channels[0])
    expect(slope - 3.01, 'inclinação da densidade (dB por oitava)').toBeCloseTo(-3.01, 0)
    expect(Math.abs(slope)).toBeLessThan(0.4)
    expect(worst, 'maior desvio de uma banda').toBeLessThan(1)
  })

  it('o teste por bandas separa rosa de branco: o branco sobe 3 dB por oitava', () => {
    const white = whiteNoise(10 * SYNTH_RATE, seeded(7))
    expect(bandSlope(white).slope).toBeCloseTo(3, 0)
    expect(Math.abs(bandSlope(pinkNoise(10 * SYNTH_RATE, seeded(7))).slope)).toBeLessThan(0.4)
  })
})
