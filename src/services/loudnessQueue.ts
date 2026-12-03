import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import { analyzeLoudness } from '../audio/loudnessAnalysis'
import type { AssetLoudness, AssetMeta } from '../domain/types'
import { sanitizeLoudness } from '../domain/validation'
import { getAsset, saveAssetLoudness } from '../persistence/assetRepo'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'

/** Silêncio necessário antes de começar ou retomar a medição (ms). */
const QUIET_MS = 2000
/** Folga entre um passo da fila e o próximo (ms). */
const GAP_MS = 300

interface LoudnessQueueState {
  /** Áudio sendo medido agora. */
  current: string | null
  /** Áudios que não deu para ler nesta sessão: ficam fora da fila até o app abrir de novo. */
  failed: Record<string, true>
}

/** Situação da fila de medição, para a interface ("Medindo o volume…", "não foi possível ler"). */
export const useLoudnessQueue = create<LoudnessQueueState>()(() => ({ current: null, failed: {} }))

export interface LoudnessQueueOptions {
  analyze(blob: Blob, duration: number, signal: AbortSignal): Promise<AssetLoudness>
  quietMs: number
  gapMs: number
}

/**
 * Fila de medição do volume ("Nivelar o volume das músicas"): mede, um áudio por vez e na ordem do
 * roteiro, as faixas ainda sem medição — as recém-importadas e, ao abrir um evento, as antigas.
 * Só roda no modo edição e com tudo em silêncio: se algo começa a tocar (faixa, efeito ou prévia)
 * ou o ao vivo entra, a medição em curso é largada (o áudio volta para a fila e a memória dele é
 * solta) e a fila espera o silêncio voltar. Nunca atrapalha o evento. Retorna a função que desliga.
 */
export function startLoudnessQueue(options: Partial<LoudnessQueueOptions> = {}): () => void {
  const { analyze = analyzeLoudness, quietMs = QUIET_MS, gapMs = GAP_MS } = options
  /** Medido, mas ainda não gravado no banco: a gravação também espera o silêncio. */
  const unsaved = new Map<string, AssetLoudness>()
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

  /** Algo começou a tocar, o ao vivo entrou ou o evento foi trocado: larga o que estiver medindo. */
  const pause = (): void => {
    cancelTimer()
    job?.abort()
  }

  /** Medição pronta vale na hora no evento aberto: tela e próximos disparos (o que já toca não muda). */
  const apply = (id: string, loudness: AssetLoudness): void => {
    const store = useProjectStore.getState()
    const meta = store.assets[id]
    if (meta && meta.loudness === null) store.upsertAsset({ ...meta, loudness })
    const registry = AudioEngine.get().registry
    if (registry.hasBlob(id)) registry.setLoudness(id, loudness)
  }

  /** Próximo da fila: áudio de faixa do roteiro, na ordem, ainda sem medição. */
  const next = (): AssetMeta | null => {
    const { project, assets } = useProjectStore.getState()
    const { failed } = useLoudnessQueue.getState()
    for (const cue of project?.cues ?? []) {
      const meta = cue.assetId ? assets[cue.assetId] : undefined
      if (meta && meta.loudness === null && !failed[meta.id] && !unsaved.has(meta.id)) return meta
    }
    return null
  }

  async function save(id: string, loudness: AssetLoudness): Promise<void> {
    try {
      await saveAssetLoudness(id, loudness)
    } catch (err) {
      // Fica só na memória desta sessão; na próxima, o áudio é medido de novo.
      console.warn('[StageCue] não foi possível gravar o volume medido', err)
    } finally {
      unsaved.delete(id)
    }
  }

  async function measure(meta: AssetMeta, signal: AbortSignal): Promise<void> {
    useLoudnessQueue.setState({ current: meta.id })
    const record = await getAsset(meta.id)
    if (!record) return // apagado no meio do caminho
    const stored = sanitizeLoudness(record.loudness)
    if (stored) {
      apply(meta.id, stored) // já medido (em outra janela, por exemplo)
      return
    }
    let loudness: AssetLoudness
    try {
      loudness = await analyze(record.blob, record.duration, signal)
    } catch (err) {
      if (signal.aborted) return // pausa: volta para a fila
      console.warn(`[StageCue] não foi possível medir o volume de "${meta.name}"`, err)
      useLoudnessQueue.setState((s) => ({ failed: { ...s.failed, [meta.id]: true } }))
      return
    }
    apply(meta.id, loudness)
    unsaved.set(meta.id, loudness)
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
