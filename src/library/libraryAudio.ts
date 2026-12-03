import { guessAudioMime } from '../domain/validation'
import { slicePacer } from '../lib/pacer'
import { probeDuration } from '../services/assetService'
import { libraryFileUrl, type FileSound, type LibrarySound } from './catalog'
import SynthWorker from './synth.worker?worker&inline'
import { synthesizeWav, type SynthReply, type SynthRequest } from './synthRender'
import type { SynthId } from './synths'

// O áudio de um som da biblioteca, pronto para a prévia e para entrar no evento: o sintetizado vira
// WAV de 16 bits na hora (num Web Worker); o de arquivo vem da pasta biblioteca/ (guardada no app para
// uso offline). Testado em tests/libraryAudio.test.ts.

export interface LibraryAudio {
  blob: Blob
  /** Duração (s). */
  duration: number
}

/** Maior arquivo aceito da pasta da biblioteca: efeito é curto, mais que isto é arquivo errado. */
export const MAX_LIBRARY_FILE_BYTES = 20 * 1024 * 1024

/** Leitura de um som de arquivo (os testes trocam). */
export interface LibraryFileDeps {
  fetch(url: string): Promise<Response>
  probeDuration(blob: Blob): Promise<number>
}

const browserDeps: LibraryFileDeps = { fetch: (url) => fetch(url), probeDuration }

/** Cria o worker da síntese (os testes trocam). */
export type SynthWorkerFactory = () => Worker

/** Worker da síntese que não responde neste tempo é dado como quebrado (ms). O gongo leva menos de 1 s. */
const SYNTH_WORKER_TIMEOUT_MS = 15_000

const NO_WORKER = '[GoStage] biblioteca: sem worker, gerando o som na thread da página'

/** Sem Worker (Node, testes) ou depois de uma falha dele, os sons são gerados na thread da página. */
let workerUsable = typeof Worker === 'function'

const newSynthWorker: SynthWorkerFactory = () => new SynthWorker()

/**
 * Gera um som sintetizado e grava em WAV estéreo de 16 bits num Web Worker: a thread da página fica
 * livre (o relógio do motor de áudio segue no tempo e a tela responde). Sem worker, gera na thread da
 * página depois de ceder a vez (o "gerando…" aparece antes): o WAV sai em partes, mas a síntese é uma
 * conta só e trava a página enquanto dura (no gongo, centenas de ms num notebook fraco). `createWorker`
 * null = direto na thread da página.
 */
export async function renderSynth(
  id: SynthId,
  createWorker: SynthWorkerFactory | null = workerUsable ? newSynthWorker : null,
): Promise<LibraryAudio> {
  if (createWorker) {
    const audio = await synthInWorker(id, createWorker)
    if (audio) return audio
    workerUsable = false
  }
  await nextPaint()
  return synthesizeWav(id, slicePacer())
}

/**
 * O som gerado num worker novo, encerrado ao terminar. `null` se o worker não deu (bloqueado, com
 * falha ou mudo): aí a página gera. Erro da própria receita volta como erro: na página daria o mesmo.
 */
function synthInWorker(id: SynthId, createWorker: SynthWorkerFactory): Promise<LibraryAudio | null> {
  let worker: Worker
  try {
    worker = createWorker()
  } catch (err) {
    console.warn(NO_WORKER, err)
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    const settle = (reply: SynthReply | Error): void => {
      clearTimeout(timer)
      worker.terminate()
      if (reply instanceof Error) {
        console.warn(NO_WORKER, reply)
        resolve(null)
      } else if (reply.type === 'done') {
        resolve({ blob: reply.blob, duration: reply.duration })
      } else {
        reject(new Error(reply.message))
      }
    }
    const timer = setTimeout(() => settle(new Error('o worker da síntese não respondeu')), SYNTH_WORKER_TIMEOUT_MS)
    worker.onmessage = (event: MessageEvent<SynthReply>) => settle(event.data)
    worker.onerror = (event) => {
      event.preventDefault()
      settle(new Error(event.message || 'o worker da síntese falhou'))
    }
    worker.onmessageerror = () => settle(new Error('mensagem ilegível do worker da síntese'))
    try {
      worker.postMessage({ id } satisfies SynthRequest)
    } catch (err) {
      settle(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Cede a vez até a tela ser desenhada (o "gerando…" aparece antes da conta pesada). Aba escondida não
 * desenha e o quadro não vem: o relógio de 100 ms garante que a conta segue.
 */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(resolve, 0)
      return
    }
    const fallback = setTimeout(resolve, 100)
    requestAnimationFrame(() => {
      clearTimeout(fallback)
      setTimeout(resolve, 0)
    })
  })
}

/**
 * Lê um som de arquivo da biblioteca. O tipo vem da extensão do catálogo, não do servidor. A falha diz
 * ao operador o que houve: sem conexão (fetch rejeitado ou a leitura caiu no meio), o app ainda não
 * guardou o som para uso sem internet; 404, o arquivo não está neste GoStage; outra resposta, o código.
 * Arquivo grande demais é recusado antes de baixar, pelo tamanho anunciado, quando o servidor manda.
 */
export async function readLibraryFile(sound: FileSound, deps: LibraryFileDeps = browserDeps): Promise<LibraryAudio> {
  const name = `“${sound.name}”`
  const offline = `${name} ainda não está nos arquivos deste GoStage para uso sem internet: abra o GoStage com internet uma vez.`
  const tooBig = `${name}: o arquivo da biblioteca está vazio ou grande demais.`
  let response: Response
  try {
    response = await deps.fetch(libraryFileUrl(sound))
  } catch {
    throw new Error(offline)
  }
  if (response.status === 404) throw new Error(`${name} não está nos arquivos deste GoStage (${sound.file}).`)
  if (!response.ok) throw new Error(`${name}: não deu para ler o arquivo da biblioteca (erro ${response.status}).`)
  if (Number(response.headers.get('content-length')) > MAX_LIBRARY_FILE_BYTES) {
    // Não baixa o resto.
    response.body?.cancel().catch(() => undefined)
    throw new Error(tooBig)
  }
  let data: ArrayBuffer
  try {
    data = await response.arrayBuffer()
  } catch {
    throw new Error(offline)
  }
  if (data.byteLength === 0 || data.byteLength > MAX_LIBRARY_FILE_BYTES) throw new Error(tooBig)
  const blob = new Blob([data], { type: guessAudioMime(sound.file) })
  let duration = 0
  try {
    duration = await deps.probeDuration(blob)
  } catch {
    // Cai na frase abaixo.
  }
  if (!(duration > 0) || !Number.isFinite(duration)) throw new Error(`${name}: o navegador não conseguiu abrir este áudio.`)
  return { blob, duration }
}

/** Sons já prontos nesta abertura da janela (a prévia e o "Usar" do mesmo som não geram duas vezes). */
const ready = new Map<string, Promise<LibraryAudio>>()

/** O áudio de um som, gerado ou lido uma vez só enquanto a janela está aberta. Falha não fica guardada. */
export function loadLibraryAudio(sound: LibrarySound, deps?: LibraryFileDeps): Promise<LibraryAudio> {
  const cached = ready.get(sound.id)
  if (cached) return cached
  const task = sound.origin === 'sintetizado' ? renderSynth(sound.id) : readLibraryFile(sound, deps)
  ready.set(sound.id, task)
  task.catch(() => {
    if (ready.get(sound.id) === task) ready.delete(sound.id)
  })
  return task
}

/** Esquece os sons prontos (a janela fechou): a memória volta. */
export function forgetLibraryAudio(): void {
  ready.clear()
}
