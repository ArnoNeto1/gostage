import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import { levelingGainDb } from '../audio/decisions'
import { hasOpenInput, isSoundLive } from '../audio/liveSound'
import { TOO_LONG, analyzeAudio } from '../audio/loudnessAnalysis'
import type { AssetAnalysis, AssetLoudness, AssetMeta } from '../domain/types'
import { getAsset, saveAssetAnalysis, toAssetMeta } from '../persistence/assetRepo'
import { deleteKv, getKv, setKv } from '../persistence/db'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'

/** Silêncio necessário antes de começar ou retomar a medição (ms). */
const QUIET_MS = 2000
/** Folga entre um passo da fila e o próximo (ms). */
const GAP_MS = 300
/**
 * Vezes seguidas que a análise de um mesmo áudio pode ficar sem terminar (o app caiu ou fechou no
 * meio dela). Na segunda, ele fica sem medição, de vez: senão um arquivo que derruba o app o
 * derrubaria de novo a cada abertura (o app de Windows recarrega sozinho: seria um laço de quedas).
 */
const MAX_UNFINISHED = 2
/** Ajuste a partir do qual a medição de uma faixa que já tocou nesta sessão vira aviso (dB). */
const NOTICE_MIN_DB = 1

interface LoudnessQueueState {
  /** Áudio sendo analisado agora. */
  current: string | null
  /** Áudios que não deu para ler nesta sessão: ficam fora da fila até o app abrir de novo. */
  failed: Record<string, true>
  /** Áudio que o editor aberto está esperando: passa na frente da fila. */
  priority: string | null
}

/** Situação da fila, para a interface ("Medindo o volume…", "Desenhando a forma de onda…", falha de leitura). */
export const useLoudnessQueue = create<LoudnessQueueState>()(() => ({ current: null, failed: {}, priority: null }))

export interface LoudnessQueueOptions {
  analyze(blob: Blob, duration: number, signal: AbortSignal): Promise<AssetAnalysis>
  quietMs: number
  gapMs: number
}

/** Trava contra queda (kv `analysisPending`): a análise deste áudio começou e ainda não terminou. */
export interface PendingAnalysis {
  assetId: string
  /** Vezes seguidas que a análise dele começou sem terminar, contando a que está marcada. */
  attempts: number
}

/** Trava lida do banco: forma e valores conferidos; qualquer coisa estranha = sem trava. */
export function sanitizePendingAnalysis(raw: unknown): PendingAnalysis | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { assetId, attempts } = raw as Record<string, unknown>
  if (typeof assetId !== 'string' || assetId.length === 0 || assetId.length > 100) return null
  if (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1) return null
  return { assetId, attempts }
}

/** Falta medir o volume ou calcular a forma de onda (arquivo longo demais fica sem forma de onda). */
export function needsAnalysis(meta: AssetMeta): boolean {
  if (meta.loudness === null) return true
  return !meta.waveform && meta.loudness.status !== 'tooLong'
}

/**
 * O editor de uma faixa abriu sem a forma de onda: o áudio dela vai para a frente da fila, no próximo
 * passo (as regras continuam: só no modo edição, com tudo em silêncio e depois de 2 s de calma; se
 * ele precisa de análise, a fila não está parada). Retorna a função que desfaz o pedido.
 */
export function prioritizeAnalysis(assetId: string): () => void {
  useLoudnessQueue.setState({ priority: assetId })
  return () => {
    if (useLoudnessQueue.getState().priority === assetId) useLoudnessQueue.setState({ priority: null })
  }
}

const formatDb = (value: number): string =>
  value.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/**
 * A medição chegou para um áudio de faixa que já tocou nesta sessão, sem ajuste (e o operador pode
 * ter acertado o volume dela de ouvido): do próximo TOCAR em diante ela soa diferente. Um aviso só.
 */
function warnIfAlreadyPlayed(assetId: string, loudness: AssetLoudness): void {
  const project = useProjectStore.getState().project
  if (!project?.settings.levelMusic) return
  const gainDb = levelingGainDb(loudness)
  if (Math.abs(gainDb) < NOTICE_MIN_DB) return
  const { played } = usePlaybackStore.getState()
  const cue = project.cues.find((item) => item.assetId === assetId && played[item.id] !== undefined)
  if (!cue) return
  const direction = gainDb < 0 ? 'mais baixo' : 'mais alto'
  useUiStore
    .getState()
    .pushToast('info', `“${cue.name}” foi medida: daqui em diante toca ${formatDb(Math.abs(gainDb))} dB ${direction} (Nivelar o volume)`)
}

/** A análise terminou (bem, com erro ou largada): a trava sai. */
async function clearPending(): Promise<void> {
  try {
    await deleteKv('analysisPending')
  } catch (err) {
    console.warn('[GoStage] não foi possível limpar a trava da análise do volume', err)
  }
}

const markFailed = (id: string): void => useLoudnessQueue.setState((s) => ({ failed: { ...s.failed, [id]: true } }))

/**
 * Fila de análise dos áudios do roteiro: numa decodificação só, mede o volume ("Nivelar o volume das
 * músicas") e calcula a forma de onda do editor. Um áudio por vez, na ordem do roteiro (o do editor
 * aberto passa na frente): os recém-importados e, ao abrir um evento, os antigos sem medição ou sem
 * forma de onda. Só roda no modo edição e com tudo em silêncio: se algo começa a tocar (faixa,
 * efeito, prévia ou microfone aberto) ou o ao vivo entra, a análise em curso é largada (o áudio
 * volta para a fila e a memória dele é solta) e a fila espera o silêncio voltar. Nunca atrapalha o
 * evento. Cada análise é marcada no banco antes de decodificar (trava contra queda): o áudio que
 * derruba o app duas vezes seguidas fica sem medição. Retorna a função que desliga.
 */
export function startLoudnessQueue(options: Partial<LoudnessQueueOptions> = {}): () => void {
  const { analyze = analyzeAudio, quietMs = QUIET_MS, gapMs = GAP_MS } = options
  /** Analisado, mas ainda não gravado no banco: a gravação também espera o silêncio. */
  const unsaved = new Map<string, AssetAnalysis>()
  let job: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  /** A trava da sessão anterior já foi conferida (antes disso, nada é analisado). */
  let ready = false
  /** Análise que ficou sem terminar na sessão anterior (o app caiu ou fechou no meio dela). */
  let unfinished: PendingAnalysis | null = null

  // Microfone aberto conta como som: decodificar pesa no computador e não roda com uma entrada ao vivo.
  const busy = (): boolean => useUiStore.getState().mode !== 'edit' || isSoundLive(AudioEngine.get())

  const cancelTimer = (): void => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  /** Próximo passo daqui a `delay` ms (se já há um marcado, fica o dele). */
  const schedule = (delay = quietMs): void => {
    if (stopped || job || timer !== null || busy()) return
    timer = setTimeout(() => {
      timer = null
      void step()
    }, delay)
  }

  /** Algo começou a tocar, o ao vivo entrou ou o evento foi trocado: larga o que estiver analisando. */
  const pause = (): void => {
    cancelTimer()
    job?.abort()
  }

  /** Análise pronta vale na hora no evento aberto: tela, forma de onda e próximos disparos (o que já toca não muda). */
  const apply = (id: string, analysis: AssetAnalysis): void => {
    const store = useProjectStore.getState()
    const meta = store.assets[id]
    const loudness = meta?.loudness ?? analysis.loudness
    if (meta && (meta.loudness === null || (!meta.waveform && analysis.waveform))) {
      store.upsertAsset({ ...meta, loudness, waveform: meta.waveform ?? analysis.waveform })
    }
    const registry = AudioEngine.get().registry
    if (registry.hasBlob(id)) registry.setLoudness(id, loudness)
    // Até aqui a faixa tocava sem ajuste.
    if (meta?.loudness === null) warnIfAlreadyPlayed(id, loudness)
  }

  /** Vale na hora; a gravação no banco fica para o próximo passo em silêncio. */
  const settle = (id: string, analysis: AssetAnalysis): void => {
    apply(id, analysis)
    unsaved.set(id, analysis)
  }

  /** Próximo da fila: o áudio do editor aberto; depois, os das faixas do roteiro, na ordem. */
  const next = (): AssetMeta | null => {
    const { project, assets } = useProjectStore.getState()
    const { failed, priority } = useLoudnessQueue.getState()
    const cues = project?.cues ?? []
    const waiting = (meta: AssetMeta | undefined): meta is AssetMeta =>
      meta !== undefined && needsAnalysis(meta) && !failed[meta.id] && !unsaved.has(meta.id)
    const first = priority ? assets[priority] : undefined
    if (waiting(first) && cues.some((cue) => cue.assetId === first.id)) return first
    for (const cue of cues) {
      const meta = cue.assetId ? assets[cue.assetId] : undefined
      if (waiting(meta)) return meta
    }
    return null
  }

  async function save(id: string, analysis: AssetAnalysis): Promise<void> {
    try {
      await saveAssetAnalysis(id, analysis)
    } catch (err) {
      // Fica só na memória desta sessão; na próxima, o áudio é analisado de novo.
      console.warn('[GoStage] não foi possível gravar o volume medido e a forma de onda', err)
    } finally {
      unsaved.delete(id)
    }
  }

  /**
   * Ao iniciar: trava marcada = o app caiu ou fechou no meio daquela análise. Uma vez só (o operador
   * fechou o app, por exemplo) não condena o arquivo: ele é analisado de novo, valendo como a 2ª
   * tentativa. Na 2ª vez seguida, o áudio fica sem medição (gravado como "longo demais") e é pulado.
   */
  async function recover(): Promise<void> {
    try {
      const pending = sanitizePendingAnalysis(await getKv('analysisPending'))
      if (!pending) return
      unfinished = pending
      if (pending.attempts < MAX_UNFINISHED) return
      console.warn(`[GoStage] a análise de um áudio não terminou ${pending.attempts} vezes seguidas: ele fica sem medição`)
      if (await saveAssetAnalysis(pending.assetId, TOO_LONG)) apply(pending.assetId, TOO_LONG)
      await deleteKv('analysisPending')
    } catch (err) {
      // Se gravar falhou, `unfinished` segura o áudio: a fila também não o decodifica.
      console.warn('[GoStage] trava da análise do volume', err)
    }
  }

  async function measure(meta: AssetMeta, signal: AbortSignal): Promise<void> {
    useLoudnessQueue.setState({ current: meta.id })
    const record = await getAsset(meta.id)
    if (!record) return // apagado no meio do caminho
    const stored = toAssetMeta(record)
    if (stored.loudness !== null && !needsAnalysis(stored)) {
      apply(meta.id, { loudness: stored.loudness, waveform: stored.waveform ?? null }) // já analisado (em outra janela, por exemplo)
      return
    }
    const attempts = (unfinished?.assetId === meta.id ? unfinished.attempts : 0) + 1
    if (attempts > MAX_UNFINISHED) {
      // Já derrubou o app duas vezes seguidas (e gravar isso ao iniciar falhou): nem decodifica.
      await clearPending()
      settle(meta.id, TOO_LONG)
      return
    }
    if (signal.aborted) return // algo começou a tocar antes da análise começar: volta para a fila
    try {
      await setKv('analysisPending', { assetId: meta.id, attempts } satisfies PendingAnalysis)
    } catch (err) {
      // Sem a trava, não decodifica: um arquivo que derrubasse o app o derrubaria a cada abertura.
      console.warn(`[GoStage] análise de "${meta.name}" adiada: não foi possível marcar a trava contra queda`, err)
      markFailed(meta.id)
      return
    }
    let outcome: { analysis: AssetAnalysis } | { error: unknown }
    try {
      outcome = { analysis: await analyze(record.blob, record.duration, signal) }
    } catch (error) {
      outcome = { error }
    }
    await clearPending()
    // Pausa: volta para a fila. Não conta como queda, mas também não zera as quedas que já houve.
    if ('error' in outcome && signal.aborted) return
    if (unfinished?.assetId === meta.id) unfinished = null // terminou: o app aguentou este arquivo
    if ('error' in outcome) {
      console.warn(`[GoStage] não foi possível analisar o áudio de "${meta.name}"`, outcome.error)
      markFailed(meta.id)
      return
    }
    settle(meta.id, outcome.analysis)
  }

  async function step(): Promise<void> {
    if (stopped || !ready || job || busy()) return
    const controller = new AbortController()
    job = controller
    try {
      const [pending] = unsaved
      if (pending) {
        await save(...pending)
      } else {
        const meta = next()
        if (!meta) return // fila vazia: espera a próxima importação ou evento
        await measure(meta, controller.signal)
      }
    } catch (err) {
      console.warn('[GoStage] fila de medição do volume', err)
    } finally {
      if (job === controller) job = null
      useLoudnessQueue.setState({ current: null })
    }
    schedule(gapMs)
  }

  const onActivity = (): void => (busy() ? pause() : schedule())
  const offUi = useUiStore.subscribe((state, prev) => {
    if (state.mode !== prev.mode) onActivity()
  })
  const offPlayback = usePlaybackStore.subscribe((state, prev) => {
    const micChanged = hasOpenInput(state.engine.inputs) !== hasOpenInput(prev.engine.inputs)
    if (micChanged || state.engine.activeCount !== prev.engine.activeCount) onActivity()
  })
  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) pause()
    if (state.assets !== prev.assets || state.project !== prev.project) schedule()
  })
  void recover().then(() => {
    ready = true
    schedule()
  })

  return () => {
    stopped = true
    pause()
    offUi()
    offPlayback()
    offProject()
  }
}
