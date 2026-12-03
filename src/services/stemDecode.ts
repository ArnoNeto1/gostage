import { SEPARATION_SAMPLE_RATE } from './separationProtocol'

/** Áudio decodificado para a separação: estéreo a 44,1 kHz. */
export interface StereoSource {
  frames: number
  /** Copia os canais esquerdo e direito para os arrays (cada um com `frames` amostras). */
  copyTo(left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>): void
}

/** Contexto só para decodificar (nunca abre a placa de som): um para a sessão toda. */
let decoder: OfflineAudioContext | null = null

/**
 * Mais de 2 canais (5.1…): mixagem para estéreo pelas regras do Web Audio ("speakers"), a 44,1 kHz.
 * Também usada no áudio extraído dos vídeos (services/videoAudio.ts).
 */
export async function downmix(buffer: AudioBuffer): Promise<AudioBuffer> {
  const context = new OfflineAudioContext({ numberOfChannels: 2, length: buffer.length, sampleRate: SEPARATION_SAMPLE_RATE })
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  source.start()
  return context.startRendering()
}

/**
 * Decodifica o áudio de uma faixa a 44,1 kHz (o navegador reamostra). Mono vira estéreo (o mesmo
 * canal nos dois lados). `signal` desiste antes e depois de decodificar (a decodificação em si não
 * para). O áudio decodificado só vive até ser copiado para o buffer da separação.
 */
export async function decodeForSeparation(blob: Blob, signal: AbortSignal): Promise<StereoSource> {
  decoder ??= new OfflineAudioContext({ numberOfChannels: 2, length: 1, sampleRate: SEPARATION_SAMPLE_RATE })
  const data = await blob.arrayBuffer()
  signal.throwIfAborted()
  const decoded = await decoder.decodeAudioData(data)
  signal.throwIfAborted()
  const stereo = decoded.numberOfChannels > 2 ? await downmix(decoded) : decoded
  signal.throwIfAborted()
  return {
    frames: stereo.length,
    copyTo(left, right) {
      stereo.copyFromChannel(left, 0)
      stereo.copyFromChannel(right, stereo.numberOfChannels > 1 ? 1 : 0)
    },
  }
}
