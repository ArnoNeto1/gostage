import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import { encodeWavInParts } from '../audio/wav'
import type { AssetMeta, Cue } from '../domain/types'
import { newId } from '../lib/ids'
import { getAsset } from '../persistence/assetRepo'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'
import { AssetImportError, importGeneratedAudio } from './assetService'
import {
  HostSilentError,
  desktopSeparationHost,
  insideDesktopApp,
  openJobChannel,
  type JobChannel,
  type SeparationHost,
} from './separationHost'
import {
  SEPARATION_SAMPLE_RATE,
  bufferBytes,
  cancelMessage,
  inputReadyMessage,
  planeView,
  separationBlock,
  startMessage,
  tooManyFrames,
} from './separationProtocol'
import { buildStemCues, insertStemCues, separationEditLabel, separationReadyNotice } from './stemCues'
import { decodeForSeparation, type StereoSource } from './stemDecode'

export type SeparationPhase = 'idle' | 'confirm' | 'decoding' | 'loading' | 'separating' | 'saving' | 'error'

export interface SeparationState {
  phase: SeparationPhase
  cueId: string | null
  cueName: string
  /** Trechos prontos e total, pelo progresso do app. */
  done: number
  total: number
  /** Quando o app começou o primeiro trecho (ms): base do tempo estimado. */
  startedAt: number | null
  /** Frase do erro (fase 'error'). */
  error: string | null
}

const IDLE: SeparationState = { phase: 'idle', cueId: null, cueName: '', done: 0, total: 0, startedAt: null, error: null }

/** Situação da separação de voz, para a janela dela, o botão do editor e o aviso de fechar o app. */
export const useStemSeparation = create<SeparationState>()(() => IDLE)

const RUNNING: ReadonlySet<SeparationPhase> = new Set(['decoding', 'loading', 'separating', 'saving'])

/** Separação em andamento: fechar o app pergunta antes. */
export const isSeparating = (): boolean => RUNNING.has(useStemSeparation.getState().phase)

/** Sem nenhuma notícia do app (nem progresso) por mais que isto, a separação é dada como perdida (ms). */
const HOST_TIMEOUT_MS = 3 * 60_000

const TOO_LONG = 'Não dá para separar faixas com mais de 15 minutos.'

/** O que a separação usa de fora (os testes trocam). */
export interface SeparationDeps {
  host: SeparationHost | null
  decode(blob: Blob, signal: AbortSignal): Promise<StereoSource>
  readBlob(assetId: string): Promise<Blob | null>
  importAudio(blob: Blob, name: string): Promise<AssetMeta>
  hostTimeoutMs: number
}

const defaultDeps = (): SeparationDeps => ({
  host: desktopSeparationHost(),
  decode: decodeForSeparation,
  readBlob: async (assetId) => (await getAsset(assetId))?.blob ?? null,
  importAudio: importGeneratedAudio,
  hostTimeoutMs: HOST_TIMEOUT_MS,
})

/** Parada pelo operador (`reason` = null) ou pela regra (som, ao vivo, evento trocado). */
class SeparationCanceled extends Error {
  readonly reason: string | null

  constructor(reason: string | null) {
    super(reason ?? 'separação cancelada')
    this.name = 'SeparationCanceled'
    this.reason = reason
  }
}

/** Falha com uma frase pronta para o operador. */
class SeparationFailure extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SeparationFailure'
  }
}

let job: AbortController | null = null

const set = (patch: Partial<SeparationState>): void => useStemSeparation.setState(patch)

/** Por que a faixa não pode ser separada agora (as mesmas regras do botão); `null` = pode. */
function blockFor(cue: Cue | undefined, host: SeparationHost | null): string | null {
  if (!cue) return 'A faixa não está mais no roteiro.'
  const meta = cue.assetId ? useProjectStore.getState().assets[cue.assetId] : undefined
  return separationBlock({
    desktop: host !== null || insideDesktopApp(),
    sharedBuffers: host !== null,
    mode: useUiStore.getState().mode,
    playing: AudioEngine.get().getActiveCount() > 0,
    running: job !== null,
    hasAudio: meta !== undefined,
    duration: meta?.duration ?? 0,
  })
}

/** "Separar voz…" no editor: fecha o editor (e a prévia) e abre a janela da separação, ainda sem começar. */
export function openSeparation(cueId: string): void {
  if (useStemSeparation.getState().phase !== 'idle') return
  const cue = useProjectStore.getState().project?.cues.find((item) => item.id === cueId)
  if (!cue) return
  AudioEngine.get().stopPreview()
  useUiStore.getState().closeEditor()
  useStemSeparation.setState({ ...IDLE, phase: 'confirm', cueId, cueName: cue.name })
}

/** Fecha a janela. Com a separação em andamento, não: ela só para pelo Cancelar. */
export function closeSeparation(): void {
  if (!isSeparating()) useStemSeparation.setState(IDLE)
}

/** Cancelar (operador) ou parar pela regra, com o motivo que vira aviso. */
export function cancelSeparation(reason: string | null = null): void {
  job?.abort(new SeparationCanceled(reason))
}

/**
 * "Separar": decodifica o áudio da faixa a 44,1 kHz, entrega ao app, acompanha o progresso e cria as
 * duas faixas novas logo depois da original (um passo de Desfazer). Só no modo edição, com tudo em
 * silêncio: entrar no ao vivo, tocar algo ou trocar de evento cancela na hora. Erros viram uma frase
 * na janela; nada trava.
 */
export async function startSeparation(overrides: Partial<SeparationDeps> = {}): Promise<void> {
  const state = useStemSeparation.getState()
  if (state.phase !== 'confirm' || job) return
  const deps = { ...defaultDeps(), ...overrides }
  const cue = useProjectStore.getState().project?.cues.find((item) => item.id === state.cueId)
  const block = blockFor(cue, deps.host)
  if (block || !cue || !deps.host) {
    set({ phase: 'error', error: block ?? 'Não foi possível separar esta faixa.' })
    return
  }
  const controller = new AbortController()
  job = controller
  const stopWatching = watchActivity((reason) => controller.abort(new SeparationCanceled(reason)))
  try {
    await separate(cue, deps.host, deps, controller.signal)
  } finally {
    stopWatching()
    if (job === controller) job = null
  }
}

async function separate(source: Cue, host: SeparationHost, deps: SeparationDeps, signal: AbortSignal): Promise<void> {
  const id = newId()
  const projectId = useProjectStore.getState().project?.id
  const channel = openJobChannel(host, id)
  let buffer: ArrayBuffer | null = null
  let requested = false
  const release = (): void => {
    if (!buffer) return
    const shared = buffer
    buffer = null
    try {
      host.release(shared)
    } catch (err) {
      console.warn('[StageCue] separação: não foi possível soltar o buffer', err)
    }
  }
  try {
    set({ phase: 'decoding', error: null, done: 0, total: 0, startedAt: null })
    const blob = source.assetId ? await deps.readBlob(source.assetId) : null
    if (!blob) throw new SeparationFailure('O áudio desta faixa não foi encontrado.')
    signal.throwIfAborted()
    let stereo: StereoSource | null = await decode(deps, blob, signal)
    const frames = stereo.frames
    if (frames < 1) throw new SeparationFailure('O áudio desta faixa está vazio.')
    if (tooManyFrames(frames)) throw new SeparationFailure(TOO_LONG)

    requested = true
    host.post(startMessage(id, frames))
    const offer = await channel.next(signal, deps.hostTimeoutMs)
    if (offer.kind === 'error') throw new SeparationFailure(offer.message)
    if (offer.kind !== 'buffer') throw new SeparationFailure('O app não aceitou o pedido de separação.')
    const shared = offer.buffer
    buffer = shared
    if (offer.frames !== frames || shared.byteLength < bufferBytes(frames)) {
      throw new SeparationFailure('O app entregou um espaço de tamanho errado para o áudio.')
    }
    stereo.copyTo(planeView(shared, frames, 0), planeView(shared, frames, 1))
    stereo = null // o áudio decodificado já está no buffer compartilhado: sai da memória
    signal.throwIfAborted()
    host.post(inputReadyMessage(id))
    set({ phase: 'loading' })
    await follow(channel, signal, deps.hostTimeoutMs)

    set({ phase: 'saving' })
    // Duas passadas em fatias, cedendo a vez à interface entre elas (num áudio longo, gravar de uma
    // vez congelava a tela por segundos): o pico dos quatro planos e, depois, os dois WAV, já com o
    // fator que traz o pico para o teto. O buffer compartilhado não muda nem é copiado.
    const pause = slicePacer(signal)
    const planes = [0, 1, 2, 3].map((plane) => planeView(shared, frames, plane))
    const gain = stemPeakGain(await measureStemPeak(planes, pause))
    const instrumental = await encodeWavInParts(planes.slice(0, 2), SEPARATION_SAMPLE_RATE, { gain, pause })
    const vocal = await encodeWavInParts(planes.slice(2), SEPARATION_SAMPLE_RATE, { gain, pause })
    release()
    signal.throwIfAborted()
    if (useProjectStore.getState().project?.id !== projectId) throw new SeparationCanceled('o evento foi trocado')
    const base = fileBase(source)
    const instrumentalMeta = await deps.importAudio(instrumental, `${base} (instrumental).wav`)
    signal.throwIfAborted()
    const vocalMeta = await deps.importAudio(vocal, `${base} (voz).wav`)
    signal.throwIfAborted()
    const cues = buildStemCues(source, instrumentalMeta.id, vocalMeta.id)
    if (!insertStemCues(source.id, cues, separationEditLabel(source))) throw new SeparationCanceled('o evento foi fechado')
    useStemSeparation.setState(IDLE)
    // A original como está agora no roteiro (o operador pode ter mexido nela durante a separação).
    const original = useProjectStore.getState().project?.cues.find((cue) => cue.id === source.id)
    const notice = separationReadyNotice(original, cues)
    useUiStore.getState().pushToast(notice.level, notice.message, notice.sticky)
  } catch (err) {
    if (requested) {
      try {
        host.post(cancelMessage(id)) // o app para (ou ignora, se já terminou)
      } catch {
        // App fechando: não há o que parar.
      }
    }
    const canceled = signal.aborted ? signal.reason : err
    if (canceled instanceof SeparationCanceled) {
      useStemSeparation.setState(IDLE)
      if (canceled.reason) useUiStore.getState().pushToast('warning', `Separação cancelada: ${canceled.reason}.`)
      return
    }
    console.warn('[StageCue] separação de voz', err)
    set({ phase: 'error', error: describe(err) })
  } finally {
    release()
    channel.close()
  }
}

async function decode(deps: SeparationDeps, blob: Blob, signal: AbortSignal): Promise<StereoSource> {
  try {
    return await deps.decode(blob, signal)
  } catch (err) {
    if (signal.aborted) throw signal.reason
    throw new SeparationFailure('Não foi possível ler o áudio desta faixa.', { cause: err })
  }
}

/** Progresso do app até o fim. */
async function follow(channel: JobChannel, signal: AbortSignal, timeoutMs: number): Promise<void> {
  for (;;) {
    const event = await channel.next(signal, timeoutMs)
    switch (event.kind) {
      case 'progress':
        useStemSeparation.setState((s) => ({
          phase: 'separating',
          done: event.done,
          total: event.total,
          startedAt: s.startedAt ?? Date.now(),
        }))
        break
      case 'done':
        return
      case 'canceled':
        throw new SeparationCanceled('o app interrompeu a separação')
      case 'error':
        throw new SeparationFailure(event.message)
      case 'buffer':
        break // o canal já solta buffers repetidos
    }
  }
}

/** Teto do pico dos áudios separados (≈ −0,01 dBFS): o WAV de 16 bits corta seco acima de 0 dBFS. */
export const STEM_PEAK_CEILING = 0.999

/** Quadros medidos de cada vez antes de chamar a pausa (que decide se é hora de ceder a vez). */
const PEAK_BLOCK_FRAMES = 1 << 14

/**
 * Maior |amostra| dos planos, medida em blocos, com `pause` entre eles (a tela não congela num
 * áudio longo). Amostra inválida (NaN) não conta. Os planos só são lidos.
 */
export async function measureStemPeak(planes: readonly Float32Array[], pause: () => Promise<void>): Promise<number> {
  const frames = planes.reduce((most, plane) => Math.max(most, plane.length), 0)
  let peak = 0
  for (let start = 0; start < frames; start += PEAK_BLOCK_FRAMES) {
    if (start > 0) await pause()
    for (const plane of planes) {
      const end = Math.min(plane.length, start + PEAK_BLOCK_FRAMES)
      for (let i = start; i < end; i++) {
        const level = Math.abs(plane[i])
        if (level > peak) peak = level
      }
    }
  }
  return peak
}

/**
 * O instrumental sai com a compensação do modelo (×1,019) e a voz é a mistura menos ele: numa música
 * masterizada no talo, algumas amostras passam de 0 dBFS e o WAV cortaria seco (distorção). Passou do
 * teto, os dois áudios descem juntos o necessário (somados, continuam sendo a mistura): este é o
 * fator, aplicado na conversão para 16 bits (1 = nada muda).
 */
export const stemPeakGain = (peak: number, ceiling = STEM_PEAK_CEILING): number => (peak > ceiling ? ceiling / peak : 1)

/** Trabalho seguido na thread da página antes de ceder a vez à interface (ms). */
const SLICE_BUDGET_MS = 8

/**
 * Cede a vez a tudo o que está na fila da página: cliques, desenho da tela e os relógios (o
 * setInterval que guia o motor de áudio inclusive). Uma mensagem de MessageChannel entra no fim da
 * fila, como os relógios — o scheduler.yield() passaria na frente deles — e não tem o atraso mínimo
 * de 4 ms do setTimeout repetido.
 */
function yieldToUi(): Promise<void> {
  if (typeof MessageChannel !== 'function') return new Promise((resolve) => setTimeout(resolve, 0))
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

/**
 * Pausa entre as fatias de um trabalho longo na thread da página: confere o cancelamento toda vez e,
 * passados `budgetMs` desde a última, cede a vez à interface. Cancelado, rejeita com o motivo.
 */
export function slicePacer(signal: AbortSignal, budgetMs = SLICE_BUDGET_MS): () => Promise<void> {
  let since = performance.now()
  return async () => {
    signal.throwIfAborted()
    if (performance.now() - since < budgetMs) return
    await yieldToUi()
    signal.throwIfAborted()
    since = performance.now()
  }
}

/** Nome dos arquivos novos: o do áudio original, sem a extensão. */
function fileBase(source: Cue): string {
  const meta = source.assetId ? useProjectStore.getState().assets[source.assetId] : undefined
  const name = (meta?.name ?? source.name).replace(/\.[^./\\]{1,8}$/, '').trim()
  return (name || 'Faixa').slice(0, 150)
}

function describe(err: unknown): string {
  if (err instanceof SeparationFailure) return err.message
  if (err instanceof HostSilentError) return 'O app parou de responder à separação. Tente de novo.'
  if (err instanceof AssetImportError) return `As faixas separadas não foram gravadas: ${err.message}`
  return `A separação falhou: ${err instanceof Error ? err.message : String(err)}`
}

/** Som começou, o ao vivo entrou ou o evento foi trocado: a separação para na hora. */
function watchActivity(stop: (reason: string) => void): () => void {
  const check = (): void => {
    if (useUiStore.getState().mode !== 'edit') stop('o modo ao vivo entrou')
    else if (AudioEngine.get().getActiveCount() > 0) stop('começou a tocar um som')
  }
  const offUi = useUiStore.subscribe((state, prev) => {
    if (state.mode !== prev.mode) check()
  })
  const offPlayback = usePlaybackStore.subscribe((state, prev) => {
    if (state.engine.activeCount !== prev.engine.activeCount) check()
  })
  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) stop('o evento foi trocado')
  })
  return () => {
    offUi()
    offPlayback()
    offProject()
  }
}
