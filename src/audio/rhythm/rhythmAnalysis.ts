import { RHYTHM_VERSION } from '../../domain/rhythm'
import type { AssetRhythm } from '../../domain/types'
import type { BeatModelRunner } from '../../services/beatModelHost'
import { withinMeasureLimits } from '../loudnessAnalysis'
import { aggregateChunks, chunkStarts, packChunks } from './beatChunks'
import { beatStrength, pickBeats } from './beatPeaks'
import { MEL, logMelSpectrogram, spectrogramFrames } from './melSpectrogram'

/**
 * Teto do modelo (s): 20 min dão 41 trechos, e o app aceita até 64. NÃO é o limite que vale: antes
 * dele vem o da medição (`withinMeasureLimits`: 15 min e 300 MB), então acima de 15 min o áudio já
 * fica sem as batidas. Este teto só confere a duração do áudio decodificado (a gravada pode mentir).
 */
export const MAX_RHYTHM_SECONDS = 20 * 60

/** Áudio que não é analisado: longo demais ou sem duração conhecida. */
const skipped = (): AssetRhythm => ({ status: 'skipped', version: RHYTHM_VERSION })

/**
 * Batidas de um áudio mono a 22 050 Hz: espectrograma (igual ao do Beat This!), trechos de 1500
 * quadros para o modelo no app de Windows, as chances dele juntadas de volta e as batidas e os tempos
 * fortes escolhidos como no código oficial. `signal` larga entre as fatias do espectrograma e no meio
 * do modelo (rejeita com o motivo).
 */
export async function rhythmFromSamples(samples: Float32Array, signal: AbortSignal, runModel: BeatModelRunner): Promise<AssetRhythm> {
  const frames = spectrogramFrames(samples.length)
  const spect = await logMelSpectrogram(samples, signal)
  const starts = chunkStarts(frames)
  const out = await runModel(starts.length, (input) => packChunks(spect, frames, starts, input), signal)
  const aggregated = aggregateChunks(out.beat, out.downbeat, starts, frames)
  const { beats, downbeats } = pickBeats(aggregated.beat, aggregated.downbeat)
  return {
    status: 'analyzed',
    version: RHYTHM_VERSION,
    beats: Float32Array.from(beats),
    downbeats: Float32Array.from(downbeats),
    strength: beatStrength(aggregated.beat, beats),
  }
}

/** Contexto só para decodificar a 22 050 Hz (nunca renderiza nem abre a placa de som): um para a sessão toda. */
let decoder: OfflineAudioContext | null = null

/** Os canais do áudio decodificado num só, pela média (o espectrograma do modelo é mono). */
function mixDown(buffer: AudioBuffer): Float32Array {
  const channels = buffer.numberOfChannels
  if (channels === 1) return buffer.getChannelData(0)
  const mono = new Float32Array(buffer.length)
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel)
    for (let i = 0; i < mono.length; i++) mono[i] += data[i]
  }
  for (let i = 0; i < mono.length; i++) mono[i] /= channels
  return mono
}

/**
 * Analisa as batidas de um arquivo de áudio. Fora dos limites da medição (duração desconhecida,
 * acima de 15 min ou acima de 300 MB: decodificar sem limite derruba a página) → `skipped`, sem ler
 * nem decodificar. O limite efetivo é este, o da medição: com ele em 15 min, os 20 min de
 * `MAX_RHYTHM_SECONDS` não contam na entrada.
 * Senão, decodifica num OfflineAudioContext próprio a 22 050 Hz (o decodificador reamostra, mas
 * mantém os canais do arquivo), junta os canais pela média e segue em `rhythmFromSamples`. `signal`
 * larga antes de ler, antes e depois de decodificar (a decodificação em si não para) e daí em diante.
 */
export async function analyzeRhythm(blob: Blob, duration: number, signal: AbortSignal, runModel: BeatModelRunner): Promise<AssetRhythm> {
  if (duration > MAX_RHYTHM_SECONDS || !withinMeasureLimits(duration, blob.size)) return skipped()
  signal.throwIfAborted()
  decoder ??= new OfflineAudioContext({ numberOfChannels: 1, length: 1, sampleRate: MEL.sampleRate })
  const data = await blob.arrayBuffer()
  signal.throwIfAborted()
  const decoded = await decoder.decodeAudioData(data)
  signal.throwIfAborted()
  // A duração gravada no arquivo pode estar errada: o que vale é a do áudio decodificado.
  if (decoded.duration > MAX_RHYTHM_SECONDS) return skipped()
  return rhythmFromSamples(mixDown(decoded), signal, runModel)
}
