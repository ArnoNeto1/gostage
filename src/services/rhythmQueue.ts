import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import { hasOpenInput, isSoundLive } from '../audio/liveSound'
import { analyzeRhythm } from '../audio/rhythm/rhythmAnalysis'
import { RHYTHM_VERSION } from '../domain/rhythm'
import { effectiveFollow } from '../domain/sequence'
import type { AssetMeta, AssetRhythm, Cue, ProjectSettings } from '../domain/types'
import { getAsset, saveAssetRhythm, toAssetMeta } from '../persistence/assetRepo'
import { deleteKv, getKv, setKv } from '../persistence/db'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'
import { BeatHostError, createBeatModelRunner, type BeatModelRunner } from './beatModelHost'
import { needsAnalysis, sanitizePendingAnalysis, useLoudnessQueue, type PendingAnalysis } from './loudnessQueue'
import { desktopSeparationHost, insideDesktopApp } from './separationHost'
import { useStemSeparation } from './stemSeparation'

/** Silêncio necessário antes de começar ou retomar a análise (ms). */
const QUIET_MS = 2000
/** Folga entre um passo da fila e o próximo (ms). */
const GAP_MS = 300
/** Espera mais longa depois de recusas seguidas do app por estar ocupado (ms). */
const BUSY_MAX_WAIT_MS = 60_000
/**
 * Vezes seguidas que a análise de um mesmo áudio pode ficar sem terminar (o app caiu ou fechou no
 * meio dela). Na segunda, ele fica sem ritmo, de vez (a mesma regra da medição do volume).
 */
const MAX_UNFINISHED = 2

const DESKTOP_ONLY = 'Disponível no app de Windows'
const OLD_RUNTIME = 'Atualize o WebView2 Runtime para usar a troca inteligente'

/** Ritmo de quem derrubou o app duas vezes seguidas: não tenta de novo. */
const FAILED: AssetRhythm = { status: 'failed', version: RHYTHM_VERSION }
/** Ritmo de quem não é analisado (o mesmo de `analyzeRhythm` para áudio longo demais). */
const SKIPPED: AssetRhythm = { status: 'skipped', version: RHYTHM_VERSION }

interface RhythmQueueState {
  /** Áudio com as batidas sendo analisadas agora. */
  current: string | null
  /** Áudios que não deu para analisar nesta sessão: ficam fora da fila até o app abrir de novo. */
  failed: Record<string, true>
  /** Por que a análise das batidas não roda neste computador (nesta sessão); `null` = roda. */
  unavailable: string | null
  /** Áudios que o editor aberto está esperando: passam na frente da fila. */
  priority: readonly string[]
}

/** Situação da fila, para a interface ("Analisando as batidas…", motivo de não rodar). */
export const useRhythmQueue = create<RhythmQueueState>()(() => ({ current: null, failed: {}, unavailable: null, priority: [] }))

export interface RhythmQueueOptions {
  analyze(blob: Blob, duration: number, signal: AbortSignal, runModel: BeatModelRunner): Promise<AssetRhythm>
  /** O modelo de batidas; sem ele, o do app de Windows (fora dele, a fila não liga). */
  runModel: BeatModelRunner
  quietMs: number
  gapMs: number
}

/** A troca inteligente vale nesta faixa: "Emendar na próxima" ligado (na faixa ou no roteiro), a opção e sem "Repetir". */
export function smartFollowing(cue: Cue, settings: ProjectSettings): boolean {
  const follow = effectiveFollow(cue, settings)
  return follow.autoFollow && follow.smartFollow && !cue.loop
}

/**
 * Áudios que precisam do ritmo, na ordem do roteiro e sem repetir: o de cada faixa com a troca
 * inteligente valendo e o da faixa logo depois dela; e o de cada faixa com o Repetir trecho (o encaixe
 * dos marcadores e o trecho padrão usam os tempos fortes dela; a próxima não entra por isso).
 * Faixa sem áudio (ou com o áudio fora do evento) fica fora.
 */
export function rhythmTargets(cues: readonly Cue[], assets: Record<string, AssetMeta>, settings: ProjectSettings): string[] {
  const targets: string[] = []
  const add = (assetId: string | null | undefined): void => {
    if (assetId && assets[assetId] && !targets.includes(assetId)) targets.push(assetId)
  }
  cues.forEach((cue, index) => {
    if (cue.vamp) add(cue.assetId)
    if (!smartFollowing(cue, settings)) return
    add(cue.assetId)
    add(cues[index + 1]?.assetId)
  })
  return targets
}

/** Falta o ritmo, e o volume e a forma de onda já estão prontos: a fila de medição vai primeiro. */
export function needsRhythm(meta: AssetMeta): boolean {
  return !meta.rhythm && !needsAnalysis(meta)
}

/**
 * O editor de uma faixa com a troca inteligente (ou com o Repetir trecho) abriu: os áudios dela (e da
 * próxima) vão para a frente da fila, no próximo passo (as regras continuam: só no modo edição, com tudo
 * em silêncio e só os áudios que a fila analisaria). Vale o pedido mais novo. Retorna a função que desfaz o pedido.
 */
export function prioritizeRhythm(assetIds: readonly string[]): () => void {
  const priority = [...assetIds]
  useRhythmQueue.setState({ priority })
  return () => {
    if (useRhythmQueue.getState().priority === priority) useRhythmQueue.setState({ priority: [] })
  }
}

/**
 * Editor de uma faixa com o Repetir trecho: o áudio dela vai para a frente da fila se ainda falta o ritmo dele.
 * Com a troca inteligente valendo, o campo dela já pede este áudio (e o da próxima): `null`, para um pedido
 * não tomar o lugar do outro.
 */
export function vampRhythmRequest(cue: Cue, asset: AssetMeta | undefined, settings: ProjectSettings): string | null {
  if (!cue.vamp || !cue.assetId || !asset || asset.rhythm || smartFollowing(cue, settings)) return null
  return cue.assetId
}

/**
 * Mostra "Analisando as batidas…" no editor do trecho: o pedido do trecho (`vampRhythmRequest`) está de pé, ou seja,
 * trecho ligado e ritmo faltando, e a análise ainda vai rodar (na fila ou rodando): não falhou e roda neste computador.
 */
export function vampBeatsPending(request: string | null, queue: Pick<RhythmQueueState, 'failed' | 'unavailable'>): boolean {
  return request !== null && queue.unavailable === null && !queue.failed[request]
}

/** A análise terminou (bem, com erro ou largada): a trava sai. */
async function clearPending(): Promise<void> {
  try {
    await deleteKv('rhythmPending')
  } catch (err) {
    console.warn('[GoStage] não foi possível limpar a trava da análise das batidas', err)
  }
}

const markFailed = (id: string): void => useRhythmQueue.setState((s) => ({ failed: { ...s.failed, [id]: true } }))

/** O modelo do app de Windows; fora dele (ou com o WebView2 antigo) `null`, e a tela fica sabendo por quê. */
function desktopModel(): BeatModelRunner | null {
  const host = desktopSeparationHost()
  if (host) return createBeatModelRunner(host)
  useRhythmQueue.setState({ unavailable: insideDesktopApp() ? OLD_RUNTIME : DESKTOP_ONLY })
  return null
}

/**
 * Fila da análise das batidas (Emendar inteligente), no app de Windows: um áudio por vez, os das
 * faixas com a troca inteligente e os das faixas logo depois delas (o do editor aberto passa na
 * frente), depois que a fila de medição deixou o volume e a forma de onda prontos. Só roda no modo
 * edição, com tudo em silêncio, sem a separação de voz aberta e com a fila de medição parada: se algo
 * muda, a análise em curso é largada (o áudio volta para a fila) e a fila espera a calma voltar.
 * Nunca atrapalha o evento. Cada análise é marcada no banco antes de decodificar (trava contra
 * queda): o áudio que derruba o app duas vezes seguidas fica sem ritmo, e o que ficou sem medição
 * de volume ("longo demais") nem é decodificado. Erro fatal do app (modelo ausente ou danificado)
 * desliga a fila nesta sessão. Retorna a função que desliga.
 */
export function startRhythmQueue(options: Partial<RhythmQueueOptions> = {}): () => void {
  const { analyze = analyzeRhythm, quietMs = QUIET_MS, gapMs = GAP_MS } = options
  const model = options.runModel ?? desktopModel()
  if (!model) return () => undefined
  const runModel: BeatModelRunner = model
  /** Analisado, mas ainda não gravado no banco: a gravação também espera o silêncio. */
  const unsaved = new Map<string, AssetRhythm>()
  let job: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  /** Erro fatal do app: nada mais é analisado nesta sessão (o que já foi analisado ainda é gravado). */
  let halted = false
  /** A trava da sessão anterior já foi conferida (antes disso, nada é analisado). */
  let ready = false
  /** Análise que ficou sem terminar na sessão anterior (o app caiu ou fechou no meio dela). */
  let unfinished: PendingAnalysis | null = null
  /** Recusas seguidas do app por estar ocupado: a espera até a próxima tentativa dobra a cada uma. */
  let refusals = 0

  // Microfone aberto conta como som. A separação aberta e a medição do volume têm a vez.
  const busy = (): boolean =>
    useUiStore.getState().mode !== 'edit' ||
    isSoundLive(AudioEngine.get()) ||
    useStemSeparation.getState().phase !== 'idle' ||
    useLoudnessQueue.getState().current !== null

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

  /** Algo começou (som, ao vivo, separação, medição) ou o evento foi trocado: larga o que estiver analisando. */
  const pause = (): void => {
    cancelTimer()
    job?.abort()
  }

  /** Ritmo pronto vale na hora no evento aberto (editor, checagem e as próximas trocas). */
  const apply = (id: string, rhythm: AssetRhythm): void => {
    const store = useProjectStore.getState()
    const meta = store.assets[id]
    if (meta && !meta.rhythm) store.upsertAsset({ ...meta, rhythm })
  }

  /** Vale na hora; a gravação no banco fica para o próximo passo em silêncio. */
  const settle = (id: string, rhythm: AssetRhythm): void => {
    apply(id, rhythm)
    unsaved.set(id, rhythm)
  }

  /** Próximo da fila: os áudios do editor aberto; depois, os alvos, na ordem do roteiro. */
  const next = (): AssetMeta | null => {
    const { project, assets } = useProjectStore.getState()
    const { failed, priority } = useRhythmQueue.getState()
    const targets = project ? rhythmTargets(project.cues, assets, project.settings) : []
    const waiting = (id: string): boolean => needsRhythm(assets[id]) && !failed[id] && !unsaved.has(id)
    const id = priority.find((item) => targets.includes(item) && waiting(item)) ?? targets.find(waiting)
    return id === undefined ? null : assets[id]
  }

  async function save(id: string, rhythm: AssetRhythm): Promise<void> {
    try {
      await saveAssetRhythm(id, rhythm)
    } catch (err) {
      // Fica só na memória desta sessão; na próxima, o áudio é analisado de novo.
      console.warn('[GoStage] não foi possível gravar as batidas analisadas', err)
    } finally {
      unsaved.delete(id)
    }
  }

  /**
   * Ao iniciar: trava marcada = o app caiu ou fechou no meio daquela análise. Uma vez só não condena
   * o arquivo: ele é analisado de novo, valendo como a 2ª tentativa. Na 2ª vez seguida, o áudio fica
   * sem ritmo (gravado como "falhou") e é pulado.
   */
  async function recover(): Promise<void> {
    try {
      const pending = sanitizePendingAnalysis(await getKv('rhythmPending'))
      if (!pending) return
      unfinished = pending
      if (pending.attempts < MAX_UNFINISHED) return
      console.warn(`[GoStage] a análise das batidas de um áudio não terminou ${pending.attempts} vezes seguidas: ele fica sem ritmo`)
      if (await saveAssetRhythm(pending.assetId, FAILED)) apply(pending.assetId, FAILED)
      await deleteKv('rhythmPending')
    } catch (err) {
      // Se gravar falhou, `unfinished` segura o áudio: a fila também não o decodifica.
      console.warn('[GoStage] trava da análise das batidas', err)
    }
  }

  /** Analisa as batidas de um áudio. `true` = o app recusou por estar ocupado (tentar de novo mais tarde). */
  async function runAnalysis(meta: AssetMeta, signal: AbortSignal): Promise<boolean> {
    useRhythmQueue.setState({ current: meta.id })
    const record = await getAsset(meta.id)
    if (!record) return false // apagado no meio do caminho
    const stored = toAssetMeta(record)
    if (stored.rhythm) {
      apply(meta.id, stored.rhythm) // já analisado (em outra janela, por exemplo)
      return false
    }
    if (meta.loudness?.status === 'tooLong' || stored.loudness?.status === 'tooLong') {
      // Sem medição de volume: longo demais, sem duração conhecida ou derrubou o app na medição duas
      // vezes. Decodificar de novo arriscaria outra queda: fica sem ritmo, sem passar pela trava.
      settle(meta.id, SKIPPED)
      return false
    }
    const attempts = (unfinished?.assetId === meta.id ? unfinished.attempts : 0) + 1
    if (attempts > MAX_UNFINISHED) {
      // Já derrubou o app duas vezes seguidas (e gravar isso ao iniciar falhou): nem decodifica.
      await clearPending()
      settle(meta.id, FAILED)
      return false
    }
    if (signal.aborted) return false // algo começou antes da análise começar: volta para a fila
    try {
      await setKv('rhythmPending', { assetId: meta.id, attempts } satisfies PendingAnalysis)
    } catch (err) {
      // Sem a trava, não decodifica: um arquivo que derrubasse o app o derrubaria a cada abertura.
      console.warn(`[GoStage] análise das batidas de "${meta.name}" adiada: não foi possível marcar a trava contra queda`, err)
      markFailed(meta.id)
      return false
    }
    let outcome: { rhythm: AssetRhythm } | { error: unknown }
    try {
      outcome = { rhythm: await analyze(record.blob, record.duration, signal, runModel) }
    } catch (error) {
      outcome = { error }
    }
    await clearPending()
    if ('error' in outcome) {
      const { error } = outcome
      // Largada ou recusa passageira: volta para a fila. Não conta como queda, nem zera as que já houve.
      if (signal.aborted) return false
      if (error instanceof BeatHostError && error.busy) return true
      if (unfinished?.assetId === meta.id) unfinished = null // terminou: o app aguentou este arquivo
      if (error instanceof BeatHostError && error.fatal) {
        console.warn('[GoStage] análise das batidas desligada nesta sessão', error)
        halted = true
        useRhythmQueue.setState({ unavailable: error.message })
        return false
      }
      console.warn(`[GoStage] não foi possível analisar as batidas de "${meta.name}"`, error)
      markFailed(meta.id)
      return false
    }
    if (unfinished?.assetId === meta.id) unfinished = null
    settle(meta.id, outcome.rhythm)
    return false
  }

  async function step(): Promise<void> {
    if (stopped || !ready || job || busy()) return
    const controller = new AbortController()
    job = controller
    let delay = gapMs
    try {
      const [pending] = unsaved
      if (pending) {
        await save(...pending)
      } else {
        const meta = halted ? null : next()
        if (!meta) return // fila vazia (ou parada): espera a próxima mudança no roteiro ou nos áudios
        const refused = await runAnalysis(meta, controller.signal)
        refusals = refused ? refusals + 1 : 0
        if (refused) delay = Math.min(quietMs * 2 ** (refusals - 1), BUSY_MAX_WAIT_MS)
      }
    } catch (err) {
      console.warn('[GoStage] fila de análise das batidas', err)
    } finally {
      if (job === controller) job = null
      useRhythmQueue.setState({ current: null })
    }
    schedule(delay)
  }

  const onActivity = (): void => (busy() ? pause() : schedule())
  const offUi = useUiStore.subscribe((state, prev) => {
    if (state.mode !== prev.mode) onActivity()
  })
  const offPlayback = usePlaybackStore.subscribe((state, prev) => {
    const micChanged = hasOpenInput(state.engine.inputs) !== hasOpenInput(prev.engine.inputs)
    if (micChanged || state.engine.activeCount !== prev.engine.activeCount) onActivity()
  })
  const offSeparation = useStemSeparation.subscribe((state, prev) => {
    if (state.phase !== prev.phase) onActivity()
  })
  const offLoudness = useLoudnessQueue.subscribe((state, prev) => {
    if (state.current !== prev.current) onActivity()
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
    offSeparation()
    offLoudness()
    offProject()
  }
}
