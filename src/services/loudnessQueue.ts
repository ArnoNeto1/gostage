import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import { analyzeAudio } from '../audio/loudnessAnalysis'
import type { AssetAnalysis, AssetMeta } from '../domain/types'
import { getAsset, saveAssetAnalysis, toAssetMeta } from '../persistence/assetRepo'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'

/** Silêncio necessário antes de começar ou retomar a medição (ms). */
const QUIET_MS = 2000
/** Folga entre um passo da fila e o próximo (ms). */
const GAP_MS = 300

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

/**
 * Fila de análise dos áudios do roteiro: numa decodificação só, mede o volume ("Nivelar o volume das
 * músicas") e calcula a forma de onda do editor. Um áudio por vez, na ordem do roteiro (o do editor
 * aberto passa na frente): os recém-importados e, ao abrir um evento, os antigos sem medição ou sem
 * forma de onda. Só roda no modo edição e com tudo em silêncio: se algo começa a tocar (faixa,
 * efeito ou prévia) ou o ao vivo entra, a análise em curso é largada (o áudio volta para a fila e a
 * memória dele é solta) e a fila espera o silêncio voltar. Nunca atrapalha o evento. Retorna a
 * função que desliga.
 */
export function startLoudnessQueue(options: Partial<LoudnessQueueOptions> = {}): () => void {
  const { analyze = analyzeAudio, quietMs = QUIET_MS, gapMs = GAP_MS } = options
  /** Analisado, mas ainda não gravado no banco: a gravação também espera o silêncio. */
  const unsaved = new Map<string, AssetAnalysis>()
  let job: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  const busy = (): boolean => useUiStore.getState().mode !== 'edit' || AudioEngine.get().getActiveCount() > 0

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
      console.warn('[StageCue] não foi possível gravar o volume medido e a forma de onda', err)
    } finally {
      unsaved.delete(id)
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
    let analysis: AssetAnalysis
    try {
      analysis = await analyze(record.blob, record.duration, signal)
    } catch (err) {
      if (signal.aborted) return // pausa: volta para a fila
      console.warn(`[StageCue] não foi possível analisar o áudio de "${meta.name}"`, err)
      useLoudnessQueue.setState((s) => ({ failed: { ...s.failed, [meta.id]: true } }))
      return
    }
    apply(meta.id, analysis)
    unsaved.set(meta.id, analysis)
  }

  async function step(): Promise<void> {
    if (stopped || job || busy()) return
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
      console.warn('[StageCue] fila de medição do volume', err)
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
    if (state.engine.activeCount !== prev.engine.activeCount) onActivity()
  })
  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) pause()
    if (state.assets !== prev.assets || state.project !== prev.project) schedule()
  })
  schedule()

  return () => {
    stopped = true
    pause()
    offUi()
    offPlayback()
    offProject()
  }
}
