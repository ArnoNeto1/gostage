import type { OperationMode } from '../store/uiStore'

// Separação de voz e instrumental (app de Windows): as mensagens entre a página e o app
// (desktop/Separation/SeparationBridge.cs) e as regras de quando ela pode rodar. Funções puras.
//
// Ida e volta: a página pede ("start"), o app cria um buffer compartilhado e o entrega
// ("sharedbufferreceived" com { type: "…buffer", id, frames }), a página grava a mistura e avisa
// ("input-ready"); o app manda o progresso por trecho e, no fim, "done", "canceled" ou "error".
// O buffer tem 4 planos de float32 a 44,1 kHz, cada um com `frames` amostras: 0–1 = mistura
// (esquerdo, direito) na ida e instrumental na volta; 2–3 = voz.

/** Interno, não muda com o nome do app: o SeparationBridge.cs espera exatamente este prefixo. */
export const SEPARATION_PREFIX = 'stagecue:separate:'
export const SEPARATION_SAMPLE_RATE = 44100
export const SEPARATION_PLANES = 4
/** Faixa mais longa que isto não é separada: o áudio inteiro fica na memória, em 4 planos (s). */
export const MAX_SEPARATION_SECONDS = 15 * 60
/** Folga para o arredondamento da decodificação (s); o app aceita até 1 s a mais. */
const DECODE_TOLERANCE_SECONDS = 0.5
const MAX_ERROR_LENGTH = 300

/** Crédito do modelo (licença MIT): aparece perto do botão e na janela da separação. */
export const SEPARATION_CREDIT =
  'Separação por IA no próprio computador, sem internet: modelo UVR-MDX-NET-Inst_HQ_4, da equipe do Ultimate Vocal Remover (UVR), licença MIT.'

/**
 * Mensagem do app sobre um pedido (separação de voz ou análise das batidas, beatProtocol.ts). No erro,
 * só nas batidas: `fatal` = o modelo falta ou está danificado, ou o motor de IA não carrega; `busy` =
 * recusa passageira (outra análise ainda rodando ou parando, ou a separação ocupada).
 */
export type HostMessage =
  | { kind: 'progress'; id: string; done: number; total: number }
  | { kind: 'done'; id: string; frames: number }
  | { kind: 'canceled'; id: string }
  | { kind: 'error'; id: string; message: string; fatal?: boolean; busy?: boolean }

/** Dados que acompanham o buffer compartilhado entregue pelo app. */
export interface BufferInfo {
  id: string
  frames: number
}

/** Id de uma separação: 1 a 64 letras, números, "-" ou "_" (o app confere a mesma regra). */
export const isJobId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const maxFrames = (): number => Math.ceil((MAX_SEPARATION_SECONDS + 1) * SEPARATION_SAMPLE_RATE)

const isFrames = (value: unknown): value is number => isCount(value) && value >= 1 && value <= maxFrames()

/** Mensagem do app sobre uma separação, conferida; qualquer coisa fora do formato = `null`. */
export function readHostMessage(data: unknown): HostMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const fields = data as Record<string, unknown>
  const { type, id } = fields
  if (typeof type !== 'string' || !type.startsWith(SEPARATION_PREFIX) || !isJobId(id)) return null
  switch (type.slice(SEPARATION_PREFIX.length)) {
    case 'progress': {
      const { done, total } = fields
      if (!isCount(done) || !isCount(total) || total < 1 || done > total) return null
      return { kind: 'progress', id, done, total }
    }
    case 'done':
      return isFrames(fields.frames) ? { kind: 'done', id, frames: fields.frames } : null
    case 'canceled':
      return { kind: 'canceled', id }
    case 'error': {
      const { message } = fields
      if (typeof message !== 'string' || message.trim() === '') return null
      return { kind: 'error', id, message: message.trim().slice(0, MAX_ERROR_LENGTH) }
    }
    default:
      return null
  }
}

/** Dados de um buffer compartilhado da separação; `null` se o buffer não é dela. */
export function readBufferInfo(data: unknown): BufferInfo | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, id, frames } = data as Record<string, unknown>
  if (type !== `${SEPARATION_PREFIX}buffer` || !isJobId(id) || !isFrames(frames)) return null
  return { id, frames }
}

export const startMessage = (id: string, frames: number) => ({
  type: `${SEPARATION_PREFIX}start`,
  id,
  frames,
  sampleRate: SEPARATION_SAMPLE_RATE,
  channels: 2,
})

export const inputReadyMessage = (id: string) => ({ type: `${SEPARATION_PREFIX}input-ready`, id })

export const cancelMessage = (id: string) => ({ type: `${SEPARATION_PREFIX}cancel`, id })

/** Bytes do buffer compartilhado para `frames` amostras por canal. */
export const bufferBytes = (frames: number): number => frames * SEPARATION_PLANES * Float32Array.BYTES_PER_ELEMENT

/** Um plano do buffer, sem cópia. Buffer menor que o combinado: erro (nada é lido fora dele). */
export function planeView(buffer: ArrayBuffer, frames: number, plane: number): Float32Array<ArrayBuffer> {
  if (!Number.isInteger(plane) || plane < 0 || plane >= SEPARATION_PLANES) throw new RangeError('plano inválido')
  if (buffer.byteLength < bufferBytes(frames)) throw new RangeError('buffer da separação menor que o combinado')
  return new Float32Array(buffer, plane * frames * Float32Array.BYTES_PER_ELEMENT, frames)
}

/** Frase clara para a faixa que não pode ser separada pela duração; `null` = pode. */
export function durationProblem(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 'Não dá para separar: a duração deste áudio é desconhecida.'
  }
  if (seconds > MAX_SEPARATION_SECONDS) return 'Não dá para separar faixas com mais de 15 minutos.'
  return null
}

/** O áudio decodificado passou do limite (a duração gravada no arquivo pode estar errada). */
export const tooManyFrames = (frames: number): boolean =>
  frames > (MAX_SEPARATION_SECONDS + DECODE_TOLERANCE_SECONDS) * SEPARATION_SAMPLE_RATE

export interface SeparationConditions {
  /** Dentro do app de Windows (no navegador não há separação). */
  desktop: boolean
  /**
   * O WebView2 do app entrega buffers compartilhados (WebView2 Runtime 1.0.1661 ou mais novo): o
   * áudio vai e volta neles, então sem eles não há separação.
   */
  sharedBuffers: boolean
  mode: OperationMode
  /** Algo tocando (faixa, efeito ou prévia). */
  playing: boolean
  /** Outra separação aberta ou em andamento. */
  running: boolean
  hasAudio: boolean
  /** Duração do áudio da faixa (s); 0 = desconhecida. */
  duration: number
}

/** Por que a separação não pode começar agora; `null` = pode. */
export function separationBlock(c: SeparationConditions): string | null {
  if (!c.desktop) return 'Disponível no app de Windows'
  if (!c.sharedBuffers) return 'Atualize o WebView2 Runtime para separar a voz'
  if (c.running) return 'Já há uma separação em andamento'
  if (c.mode !== 'edit') return 'Só no modo edição'
  if (c.playing) return 'Pare o som para separar (nada pode estar tocando)'
  if (!c.hasAudio) return 'Escolha o áudio da faixa primeiro'
  return durationProblem(c.duration)
}

/** Tempo que falta (s), pela média dos trechos prontos; `null` antes do primeiro. */
export function remainingSeconds(elapsedMs: number, done: number, total: number): number | null {
  if (done < 1 || total < done || !(elapsedMs > 0)) return null
  return ((elapsedMs / done) * (total - done)) / 1000
}

/** "Falta menos de 1 min", "Faltam cerca de 3 min"; sem estimativa ainda, "Calculando o tempo…". */
export function formatRemaining(seconds: number | null): string {
  if (seconds === null) return 'Calculando o tempo…'
  if (seconds < 60) return 'Falta menos de 1 min'
  return `Faltam cerca de ${Math.round(seconds / 60)} min`
}
