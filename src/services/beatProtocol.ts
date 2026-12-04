import { CHUNK_FRAMES } from '../audio/rhythm/beatChunks'
import { MEL } from '../audio/rhythm/melSpectrogram'
import { isJobId, type BufferInfo, type HostMessage } from './separationProtocol'

// Modelo de batidas da "Troca inteligente" (app de Windows): as mensagens entre a página e o app
// (desktop/Beats/BeatBridge.cs). Funções puras.
//
// Ida e volta, como a da separação de voz: a página pede ("start", com os trechos), o app cria um
// buffer compartilhado e o entrega ({ type: "…buffer", id, chunks }), a página grava os trechos do
// espectrograma e avisa ("input-ready"); o app manda o progresso por trecho e, no fim, "done"
// ({ chunks }), "canceled" ou "error" (com `fatal: true` quando não adianta tentar de novo, ou
// `busy: true` na recusa passageira: é só esperar e pedir de novo).
// O buffer tem chunks·1500·(128 + 2) float32: primeiro as entradas (trecho, quadro, 128 faixas),
// depois as batidas (trecho, quadro) e por fim os tempos fortes (trecho, quadro).

/** Interno, não muda com o nome do app: o BeatBridge.cs espera exatamente este prefixo. */
export const BEAT_PREFIX = 'stagecue:beats:'
/** Mais trechos que isto num pedido o app recusa (20 min de áudio dão 41). */
export const MAX_BEAT_CHUNKS = 64
/** Forma fixa do modelo: quadros de um trecho e faixas do espectrograma em cada quadro. */
export const BEAT_FRAMES = CHUNK_FRAMES
export const BEAT_BINS = MEL.bins
const MAX_ERROR_LENGTH = 300

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** Número de trechos de um pedido: inteiro de 1 a 64 (o app confere a mesma regra). */
export const isBeatChunks = (value: unknown): value is number => isCount(value) && value >= 1 && value <= MAX_BEAT_CHUNKS

/** Mensagem do app sobre uma análise de batidas, conferida; qualquer coisa fora do formato = `null`. */
export function readBeatHostMessage(data: unknown): HostMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const fields = data as Record<string, unknown>
  const { type, id } = fields
  if (typeof type !== 'string' || !type.startsWith(BEAT_PREFIX) || !isJobId(id)) return null
  switch (type.slice(BEAT_PREFIX.length)) {
    case 'progress': {
      const { done, total } = fields
      if (!isCount(done) || !isBeatChunks(total) || done > total) return null
      return { kind: 'progress', id, done, total }
    }
    case 'done':
      return isBeatChunks(fields.chunks) ? { kind: 'done', id, frames: fields.chunks } : null
    case 'canceled':
      return { kind: 'canceled', id }
    case 'error': {
      const { message } = fields
      if (typeof message !== 'string' || message.trim() === '') return null
      const text = message.trim().slice(0, MAX_ERROR_LENGTH)
      const error: Extract<HostMessage, { kind: 'error' }> = { kind: 'error', id, message: text }
      // Só `true` conta. `fatal`: modelo ausente ou danificado, ou motor de IA que não carrega.
      // `busy`: outra análise rodando (ou parando) ou a separação ocupada.
      if (fields.fatal === true) error.fatal = true
      if (fields.busy === true) error.busy = true
      return error
    }
    default:
      return null
  }
}

/** Dados de um buffer compartilhado das batidas (`frames` = trechos); `null` se o buffer não é delas. */
export function readBeatBufferInfo(data: unknown): BufferInfo | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, id, chunks } = data as Record<string, unknown>
  if (type !== `${BEAT_PREFIX}buffer` || !isJobId(id) || !isBeatChunks(chunks)) return null
  return { id, frames: chunks }
}

export const beatStartMessage = (id: string, chunks: number) => ({
  type: `${BEAT_PREFIX}start`,
  id,
  chunks,
  frames: BEAT_FRAMES,
  bins: BEAT_BINS,
})

export const beatInputReadyMessage = (id: string) => ({ type: `${BEAT_PREFIX}input-ready`, id })

export const beatCancelMessage = (id: string) => ({ type: `${BEAT_PREFIX}cancel`, id })

/** Bytes do buffer compartilhado para `chunks` trechos: entradas, batidas e tempos fortes. */
export const beatBufferBytes = (chunks: number): number =>
  chunks * BEAT_FRAMES * (BEAT_BINS + 2) * Float32Array.BYTES_PER_ELEMENT

/** Trechos inválidos ou buffer menor que o combinado: erro (nada é lido fora dele). */
function checkBuffer(buffer: ArrayBuffer, chunks: number): void {
  if (!isBeatChunks(chunks)) throw new RangeError('número de trechos inválido')
  if (buffer.byteLength < beatBufferBytes(chunks)) throw new RangeError('buffer das batidas menor que o combinado')
}

/** As entradas do buffer (trecho, quadro, 128 faixas), sem cópia: a página grava os trechos aqui. */
export function beatInputView(buffer: ArrayBuffer, chunks: number): Float32Array<ArrayBuffer> {
  checkBuffer(buffer, chunks)
  return new Float32Array(buffer, 0, chunks * BEAT_FRAMES * BEAT_BINS)
}

/** As saídas do buffer (trecho, quadro), sem cópia: as batidas e, logo depois, os tempos fortes. */
export function beatOutputViews(
  buffer: ArrayBuffer,
  chunks: number,
): { beat: Float32Array<ArrayBuffer>; downbeat: Float32Array<ArrayBuffer> } {
  checkBuffer(buffer, chunks)
  const length = chunks * BEAT_FRAMES
  const start = length * BEAT_BINS * Float32Array.BYTES_PER_ELEMENT
  return {
    beat: new Float32Array(buffer, start, length),
    downbeat: new Float32Array(buffer, start + length * Float32Array.BYTES_PER_ELEMENT, length),
  }
}
