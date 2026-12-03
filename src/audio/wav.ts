const HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2

/** Quadros por parte do WAV feito em partes (64 KiB de áudio estéreo). */
const PART_FRAMES = 1 << 14
/** Partes juntadas num Blob de cada vez (~4 MiB): a página não guarda o WAV inteiro em pedaços soltos. */
const PARTS_PER_BLOB = 64

/** Codifica um AudioBuffer em WAV PCM 16-bit (sons de teste e demo sintético). */
export function encodeWav(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels
  const frames = buffer.length
  const dataSize = frames * channels * BYTES_PER_SAMPLE
  const out = new ArrayBuffer(HEADER_BYTES + dataSize)
  const view = new DataView(out)
  writeHeader(view, channels, frames, buffer.sampleRate)

  const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c))
  let offset = HEADER_BYTES
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const s = Math.max(-1, Math.min(1, data[c][i]))
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      offset += BYTES_PER_SAMPLE
    }
  }
  return new Blob([out], { type: 'audio/wav' })
}

export interface WavPartsOptions {
  /**
   * Fator de cada amostra, aplicado em float32 antes da conversão para 16 bits: o resultado é o
   * mesmo de multiplicar o áudio (num Float32Array) e depois codificar. 1 = o áudio como está.
   */
  gain?: number
  /** Chamado entre uma parte e outra (ceder a vez à interface, conferir o cancelamento); rejeitar para. */
  pause?: () => Promise<void>
  /** Quadros por parte (os testes usam partes pequenas). */
  partFrames?: number
}

/**
 * O mesmo WAV PCM 16-bit do encodeWav, byte a byte, mas feito em partes de Blob: converte
 * `partFrames` quadros por vez e chama `pause` entre as partes, para a tela não congelar num áudio
 * longo. Os canais não mudam nem são copiados.
 */
export async function encodeWavInParts(
  channels: readonly Float32Array[],
  sampleRate: number,
  { gain = 1, pause, partFrames = PART_FRAMES }: WavPartsOptions = {},
): Promise<Blob> {
  const count = channels.length
  const frames = channels[0]?.length ?? 0
  if (count < 1 || channels.some((channel) => channel.length !== frames)) {
    throw new RangeError('WAV em partes: canais ausentes ou de tamanhos diferentes')
  }
  if (!Number.isInteger(partFrames) || partFrames < 1) throw new RangeError('WAV em partes: tamanho de parte inválido')
  const header = new ArrayBuffer(HEADER_BYTES)
  writeHeader(new DataView(header), count, frames, sampleRate)

  const blobs: Blob[] = []
  let parts: ArrayBuffer[] = []
  for (let start = 0; start < frames; start += partFrames) {
    if (start > 0) await pause?.()
    const end = Math.min(frames, start + partFrames)
    const part = new ArrayBuffer((end - start) * count * BYTES_PER_SAMPLE)
    const view = new DataView(part)
    let offset = 0
    for (let i = start; i < end; i++) {
      for (let c = 0; c < count; c++) {
        const sample = gain === 1 ? channels[c][i] : Math.fround(channels[c][i] * gain)
        const s = Math.max(-1, Math.min(1, sample))
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
        offset += BYTES_PER_SAMPLE
      }
    }
    parts.push(part)
    if (parts.length === PARTS_PER_BLOB) {
      blobs.push(new Blob(parts))
      parts = []
    }
  }
  return new Blob([header, ...blobs, ...parts], { type: 'audio/wav' })
}

function writeHeader(view: DataView, channels: number, frames: number, sampleRate: number): void {
  const dataSize = frames * channels * BYTES_PER_SAMPLE
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // tamanho do bloco fmt
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * BYTES_PER_SAMPLE, true)
  view.setUint16(32, channels * BYTES_PER_SAMPLE, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}
