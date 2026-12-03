import type { EqBands } from '../domain/types'
import { CLIP_THRESHOLD, LIMITER, METER_FFT_SIZE } from './constants'
import { limiterMakeupDb, safetyClipCurve } from './dynamics'
import { createEqChain, type EqChain } from './eq'
import { computeLevels, dbToLin, type LevelReading } from './metering'
import type { MeterReading } from './types'

export interface MasterChain {
  musicBus: GainNode
  duckGain: GainNode
  sfxBus: GainNode
  /** Barramento das entradas ao vivo (microfone, violão): vai direto ao Geral, fora do abaixar das músicas. */
  inputBus: GainNode
  masterGain: GainNode
  /** Equalizador do Geral (som da sala): faixas, efeitos e entradas ao vivo, antes do limitador. */
  eq: EqChain
  limiter: DynamicsCompressorNode
  analyserL: AnalyserNode
  analyserR: AnalyserNode
  /** Medidores pós-limiter (RMS, pico, redução de ganho), sem alocar. */
  readMeters(out: MeterReading): MeterReading
  dispose(): void
}

/**
 * Cadeia master:
 * ```
 * musicBus → duckGain ┐
 * sfxBus ─────────────┤
 * inputBus ───────────┴→ masterGain (2 canais) → eq → limiter → makeupTrim → safety → destination
 *                                                                               └→ splitter → analyser L / R
 * ```
 * - inputBus: entradas ao vivo; liga direto no masterGain, então o botão "Microfone" (que abaixa só
 *   as músicas no duckGain) nunca abafa a voz nem o violão;
 * - eq: equalizador do Geral (graves, médios, agudos), o acerto do som da sala; a prévia no fone
 *   tem contexto próprio e não passa por ele;
 * - limiter: DynamicsCompressor com os parâmetros da spec (−1 dB, knee 0, 20:1, 2 ms / 100 ms);
 * - makeupTrim: desfaz o ganho de compensação automático do compressor (teto volta a −1 dBFS);
 * - safety: clipper suave — última barreira, nada passa de ≈ −0,09 dBFS.
 * Os medidores leem o sinal final (o que vai para as caixas).
 */
export function createMasterChain(ctx: AudioContext, masterVolume: number, masterEq: EqBands): MasterChain {
  const musicBus = new GainNode(ctx, { gain: 1 })
  const duckGain = new GainNode(ctx, { gain: 1 })
  const sfxBus = new GainNode(ctx, { gain: 1 })
  const inputBus = new GainNode(ctx, { gain: 1 })
  // 2 canais explícitos: material mono sai em L e R (na caixa e no medidor).
  const masterGain = new GainNode(ctx, {
    gain: masterVolume,
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  })
  const eq = createEqChain(ctx, masterEq)
  const limiter = new DynamicsCompressorNode(ctx, { ...LIMITER })
  const makeupTrim = new GainNode(ctx, { gain: dbToLin(-limiterMakeupDb(LIMITER.threshold, LIMITER.ratio)) })
  const safety = new WaveShaperNode(ctx, { curve: safetyClipCurve(), oversample: 'none' })
  const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 })
  const analyserL = new AnalyserNode(ctx, { fftSize: METER_FFT_SIZE, smoothingTimeConstant: 0 })
  const analyserR = new AnalyserNode(ctx, { fftSize: METER_FFT_SIZE, smoothingTimeConstant: 0 })

  musicBus.connect(duckGain)
  duckGain.connect(masterGain)
  sfxBus.connect(masterGain)
  inputBus.connect(masterGain)
  masterGain.connect(eq.input)
  eq.output.connect(limiter)
  limiter.connect(makeupTrim)
  makeupTrim.connect(safety)
  safety.connect(ctx.destination)
  safety.connect(splitter)
  splitter.connect(analyserL, 0)
  splitter.connect(analyserR, 1)

  // Buffers pré-alocados: leitura por frame sem lixo de memória.
  const bufferL = new Float32Array(METER_FFT_SIZE)
  const bufferR = new Float32Array(METER_FFT_SIZE)
  const level: LevelReading = { rms: 0, peak: 0 }
  const nodes: AudioNode[] = [
    musicBus, duckGain, sfxBus, inputBus, masterGain, limiter, makeupTrim, safety, splitter, analyserL, analyserR,
  ]

  return {
    musicBus,
    duckGain,
    sfxBus,
    inputBus,
    masterGain,
    eq,
    limiter,
    analyserL,
    analyserR,
    readMeters(out) {
      analyserL.getFloatTimeDomainData(bufferL)
      analyserR.getFloatTimeDomainData(bufferR)
      computeLevels(bufferL, level)
      out.rmsL = level.rms
      out.peakL = level.peak
      computeLevels(bufferR, level)
      out.rmsR = level.rms
      out.peakR = level.peak
      out.reductionDb = limiter.reduction
      out.clip = out.peakL >= CLIP_THRESHOLD || out.peakR >= CLIP_THRESHOLD
      return out
    },
    dispose() {
      for (const node of nodes) node.disconnect()
      eq.disconnect()
    },
  }
}
