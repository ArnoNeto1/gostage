import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import { hasOpenInput, isSoundLive } from '../audio/liveSound'
import {
  AUTO_COPY,
  decideCopy,
  describeCopyError,
  isStale,
  retryDelay,
  sanitizeBackupLog,
  withRecord,
  type BackupLog,
  type BackupRecord,
  type FolderAccess,
  type PendingCopy,
} from '../backup/autoCopyRules'
import { copyEventToFolder, folderAccess, isFolderHandle, type FolderHandle } from '../backup/folderCopy'
import type { Project } from '../domain/types'
import { getKv, setKv } from '../persistence/db'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'

/** Situação da cópia automática, para a interface (seção em Eventos, aviso do cabeçalho e checagem). */
interface AutoBackupState {
  access: FolderAccess
  /** Nome da pasta escolhida. */
  folderName: string | null
  copying: boolean
  /** Fração gravada da cópia em andamento (0–1). */
  progress: number
  /** Há mudança para copiar, esperando o som parar ou o modo edição voltar. */
  blocked: 'live' | 'playing' | null
  /** Próxima cópia marcada para (ms). */
  dueAt: number | null
  /** Causa clara da última falha; `null` = a última cópia deu certo. */
  error: string | null
  /** Última cópia de cada evento (automática ou exportada). */
  log: BackupLog
  /** O aviso do cabeçalho pediu para mostrar a seção. */
  reveal: boolean
}

export const useAutoBackup = create<AutoBackupState>()(() => ({
  access: 'none',
  folderName: null,
  copying: false,
  progress: 0,
  blocked: null,
  dueAt: null,
  error: null,
  log: {},
  reveal: false,
}))

export interface AutoBackupOptions {
  debounceMs: number
  quietMs: number
  /** Primeira nova tentativa depois de uma falha (dobra a cada falha seguida). */
  retryMs: number
  /** Pasta guardada (kv `backupFolder`: o IndexedDB clona o handle). Os testes trocam por memória. */
  loadFolder(): Promise<unknown>
  saveFolder(folder: FolderHandle | null): Promise<void>
  /**
   * Seletor de pasta. `null` (padrão) = o `showDirectoryPicker` do navegador, procurado na hora do
   * clique (sem ele, o navegador não deixa escolher pasta).
   */
  pickFolder: (() => Promise<unknown>) | null
}

type DirectoryPicker = (options: { id: string; mode: 'readwrite' }) => Promise<unknown>

/**
 * `showDirectoryPicker` (Chrome, Edge e o app de Windows). O navegador lembra a última pasta pelo `id`,
 * que é interno e não muda com o nome do app (outro id esqueceria a pasta já usada).
 */
function browserPicker(): (() => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null
  const picker = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker
  return typeof picker === 'function' ? () => picker.call(window, { id: 'stagecue-copias', mode: 'readwrite' }) : null
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

interface Runtime {
  chooseFolder(): Promise<void>
  reauthorize(): Promise<void>
  copyNow(): void
  disable(): Promise<void>
  refreshAccess(): Promise<void>
  recorded(): void
}

let runtime: Runtime | null = null
let logWrites: Promise<void> = Promise.resolve()

/**
 * Registra a última cópia de um evento (a automática e a exportação manual): vale na hora para a
 * interface e fica no kv. Gravações em fila (nunca uma por cima da outra); falha aqui só é anotada.
 */
export function recordBackup(projectId: string, record: BackupRecord): Promise<void> {
  useAutoBackup.setState((s) => ({ log: withRecord(s.log, projectId, record) }))
  runtime?.recorded()
  logWrites = logWrites
    .then(() => setKv('backupLog', useAutoBackup.getState().log))
    .catch((err: unknown) => console.warn('[GoStage] não foi possível guardar o registro da cópia', err))
  return logWrites
}

/** "Escolher pasta"/"Trocar pasta": chame direto do clique (o seletor exige o gesto do operador). */
export const chooseBackupFolder = (): Promise<void> => runtime?.chooseFolder() ?? Promise.resolve()
/** "Reautorizar a pasta": chame direto do clique (o navegador exige o gesto). */
export const reauthorizeBackupFolder = (): Promise<void> => runtime?.reauthorize() ?? Promise.resolve()
/** "Fazer cópia agora" do evento aberto: sai já, ou assim que tudo estiver em silêncio no modo edição. */
export const backupNow = (): void => runtime?.copyNow()
/** "Desligar": esquece a pasta. As cópias que já estão lá ficam. */
export const disableAutoBackup = (): Promise<void> => runtime?.disable() ?? Promise.resolve()
/** Confere de novo a permissão da pasta (ao abrir a seção ou a checagem). */
export const refreshBackupAccess = (): Promise<void> => runtime?.refreshAccess() ?? Promise.resolve()

/** Clique no aviso do cabeçalho: abre Eventos e mostra a seção da cópia automática. */
export function openAutoBackupSection(): void {
  useUiStore.getState().openDialog('events')
  if (useUiStore.getState().dialog === 'events') useAutoBackup.setState({ reveal: true })
}

/**
 * Cópia de segurança automática numa pasta: uns 2 min depois da última mudança, só no modo edição,
 * com NADA tocando (prévia e microfone aberto incluídos) e sem outra cópia em andamento. O som
 * começou ou o ao vivo entrou no meio: a cópia para na hora (o arquivo anterior fica intacto) e é
 * refeita depois.
 * Erros viram estado (seção e aviso do cabeçalho), com no máximo um aviso quando passa de ok a
 * falhando. Retorna a função que desliga.
 */
export function startAutoBackup(overrides: Partial<AutoBackupOptions> = {}): () => void {
  const options: AutoBackupOptions = {
    debounceMs: AUTO_COPY.debounceMs,
    quietMs: AUTO_COPY.quietMs,
    retryMs: AUTO_COPY.retryMs,
    loadFolder: () => getKv('backupFolder'),
    saveFolder: (folder) => setKv('backupFolder', folder),
    pickFolder: null,
    ...overrides,
  }
  const set = useAutoBackup.setState
  const engine = AudioEngine.get()
  const picker = (): (() => Promise<unknown>) | null => options.pickFolder ?? browserPicker()
  /** Sem pasta: desligada, ou indisponível se o navegador não deixa escolher pasta. */
  const noFolder = (): FolderAccess => (picker() ? 'none' : 'unsupported')

  let folder: FolderHandle | null = null
  let job: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  /** Já avisou (toast) desde a última cópia boa. */
  let failing = false
  let failures = 0
  let retryAt = 0
  /** "Fazer cópia agora" ou pasta recém-escolhida: copia assim que der, sem esperar os 2 min. */
  let requested: string | null = null
  const pending = new Map<string, PendingCopy>()

  // Microfone aberto conta como som: a cópia pesa no computador e não roda com uma entrada ao vivo.
  const playing = (): boolean => isSoundLive(engine)
  const busy = (): boolean => useUiStore.getState().mode !== 'edit' || playing()
  let wasBusy = busy()
  let calmSince = Date.now()

  set({ access: noFolder(), folderName: null, copying: false, progress: 0, blocked: null, dueAt: null, error: null })

  const schedule = (delay: number): void => {
    if (stopped) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      check()
    }, Math.max(0, delay))
  }

  /** Evento aberto sem cópia em dia: entra na fila (a última mudança foi o `updatedAt` dele). */
  const markIfStale = (project: Project | null): void => {
    if (!project) return
    const known = pending.get(project.id)
    const updatedAt = Math.max(project.updatedAt, known?.updatedAt ?? 0)
    if (!isStale(useAutoBackup.getState().log[project.id], updatedAt)) {
      pending.delete(project.id)
      return
    }
    pending.set(project.id, { projectId: project.id, changedAt: known?.changedAt ?? project.updatedAt, updatedAt })
  }

  /** No máximo um aviso quando a cópia passa de ok a falhando; o resto fica como estado. */
  const warnOnce = (message: string): void => {
    if (failing) return
    failing = true
    useUiStore.getState().pushToast('warning', message)
  }

  const resetFailures = (): void => {
    failing = false
    failures = 0
    retryAt = 0
  }

  const runCopy = async (projectId: string): Promise<void> => {
    const target = folder
    if (!target || job || stopped) return
    const controller = new AbortController()
    job = controller
    set({ copying: true, progress: 0, blocked: null, dueAt: null })
    let lastPercent = -1
    try {
      const access = await folderAccess(target)
      if (access !== 'granted') {
        set({ access })
        warnOnce('A cópia automática parou: a pasta precisa ser autorizada de novo (Eventos).')
        return
      }
      const result = await copyEventToFolder(target, projectId, {
        signal: controller.signal,
        onProgress: (fraction) => {
          const percent = Math.floor(fraction * 100)
          if (percent === lastPercent) return
          lastPercent = percent
          set({ progress: fraction })
        },
      })
      if (!result) {
        pending.delete(projectId) // evento apagado: nada a copiar
        return
      }
      await recordBackup(projectId, result.record)
      const item = pending.get(projectId)
      if (item && item.updatedAt <= result.record.projectUpdatedAt) pending.delete(projectId)
      // Ainda há mudança (feita durante a cópia, ou o evento não chegou ao banco): a próxima cópia
      // deste evento só sai depois de mais 2 min. Nunca uma cópia atrás da outra sem parar.
      else if (item) pending.set(projectId, { ...item, changedAt: Math.max(item.changedAt, Date.now()) })
      resetFailures()
      set({ error: null })
    } catch (err) {
      if (controller.signal.aborted) return // interrompida (som, ao vivo, pasta trocada): refeita depois
      const failure = describeCopyError(err)
      if (failure.access) set({ access: failure.access })
      failures += 1
      retryAt = Date.now() + retryDelay(failures, options.retryMs)
      set({ error: failure.message })
      warnOnce(`A cópia automática falhou. ${failure.message}`)
    } finally {
      if (job === controller) job = null
      set({ copying: false, progress: 0 })
      schedule(0)
    }
  }

  function check(): void {
    if (stopped || job) return
    const { log, access } = useAutoBackup.getState()
    const folderReady = folder !== null && access === 'granted'
    // Esquece o que já tem cópia em dia (por exemplo, exportada à mão). Apagar durante a volta é seguro no Map.
    for (const item of pending.values()) if (!isStale(log[item.projectId], item.updatedAt)) pending.delete(item.projectId)
    if (requested !== null && folderReady && !busy()) {
      const projectId = requested
      requested = null
      void runCopy(projectId)
      return
    }
    const now = Date.now()
    const input = {
      now,
      folderReady,
      mode: useUiStore.getState().mode,
      activeCount: playing() ? Math.max(1, engine.getActiveCount()) : 0,
      copying: false,
      calmSince,
      retryAt,
      pending: [...pending.values()],
      log,
      debounceMs: options.debounceMs,
      quietMs: options.quietMs,
    }
    const decision = decideCopy(input)
    switch (decision.action) {
      case 'copy':
        void runCopy(decision.projectId)
        return
      case 'later': {
        // A hora mostrada na seção é a do evento aberto (outro evento pode estar na frente da fila).
        const openId = useProjectStore.getState().project?.id
        const open = decideCopy({ ...input, pending: input.pending.filter((item) => item.projectId === openId) })
        set({ blocked: null, dueAt: open.action === 'later' ? open.at : null })
        schedule(decision.at - now)
        return
      }
      case 'blocked':
        // Sem relógio: a volta do silêncio ou do modo edição chama a conferência de novo.
        if (decision.reason !== 'copying') set({ blocked: decision.reason, dueAt: null })
        return
      case 'none':
        set({ blocked: null, dueAt: null })
    }
  }

  /** Som começou ou o ao vivo entrou: a cópia em andamento para. Voltou a calma: conta o silêncio. */
  const onActivity = (): void => {
    const isBusy = busy()
    if (isBusy) job?.abort()
    else if (wasBusy) calmSince = Date.now()
    wasBusy = isBusy
    schedule(0)
  }

  const offUi = useUiStore.subscribe((state, prev) => {
    if (state.mode !== prev.mode) onActivity()
  })
  const offPlayback = usePlaybackStore.subscribe((state, prev) => {
    const micChanged = hasOpenInput(state.engine.inputs) !== hasOpenInput(prev.engine.inputs)
    if (micChanged || state.engine.activeCount !== prev.engine.activeCount) onActivity()
  })
  const offProject = useProjectStore.subscribe((state, prev) => {
    // Evento apagado sai da fila (não sobra uma "cópia" marcada de algo que não existe mais).
    if (state.projects !== prev.projects && state.projects.length > 0) {
      const existing = new Set(state.projects.map((summary) => summary.id))
      for (const id of pending.keys()) if (!existing.has(id)) pending.delete(id)
    }
    const project = state.project
    if (!project) return
    if (project.id !== prev.project?.id) {
      markIfStale(project)
      schedule(0)
    } else if (state.revision !== prev.revision) {
      pending.set(project.id, { projectId: project.id, changedAt: Date.now(), updatedAt: project.updatedAt })
      schedule(0)
    }
  })

  const api: Runtime = {
    async chooseFolder() {
      const pick = picker()
      if (!pick) return
      let picked: unknown
      try {
        picked = await pick()
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return // o operador cancelou
        useUiStore.getState().pushToast('error', `Não foi possível usar esta pasta (${errorText(err)}).`)
        return
      }
      if (!isFolderHandle(picked) || stopped) return
      job?.abort() // a cópia em andamento ia para a pasta antiga
      folder = picked
      resetFailures()
      set({ folderName: picked.name, access: await folderAccess(picked), error: null })
      try {
        await options.saveFolder(picked)
      } catch (err) {
        console.warn('[GoStage] não foi possível lembrar a pasta das cópias', err)
      }
      // Primeira cópia já: mostra na hora que a pasta funciona.
      requested = useProjectStore.getState().project?.id ?? null
      markIfStale(useProjectStore.getState().project)
      schedule(0)
    },

    async reauthorize() {
      const target = folder
      if (!target) return
      let access: FolderAccess = 'prompt'
      try {
        access = typeof target.requestPermission === 'function' ? await target.requestPermission({ mode: 'readwrite' }) : 'granted'
      } catch (err) {
        console.warn('[GoStage] o navegador não reautorizou a pasta', err)
      }
      if (folder !== target) return
      set({ access })
      if (access !== 'granted') return
      resetFailures()
      set({ error: null })
      markIfStale(useProjectStore.getState().project)
      schedule(0)
    },

    copyNow() {
      const project = useProjectStore.getState().project
      if (!project || !folder) return
      // Com som tocando (ou no ao vivo), o pedido espera o silêncio no modo edição: nunca copia tocando.
      requested = project.id
      schedule(0)
    },

    async disable() {
      job?.abort()
      folder = null
      requested = null
      pending.clear()
      resetFailures()
      set({ access: noFolder(), folderName: null, error: null, blocked: null, dueAt: null })
      try {
        await options.saveFolder(null)
      } catch (err) {
        console.warn('[GoStage] não foi possível esquecer a pasta das cópias', err)
      }
    },

    async refreshAccess() {
      const target = folder
      if (!target) {
        if (!stopped) set({ access: noFolder() })
        return
      }
      const access = await folderAccess(target)
      if (folder !== target || stopped) return
      const before = useAutoBackup.getState().access
      set({ access })
      if (access === 'granted' && before !== 'granted') schedule(0)
    },

    recorded() {
      schedule(0)
    },
  }
  runtime = api

  const init = async (): Promise<void> => {
    try {
      const stored = sanitizeBackupLog(await getKv('backupLog'))
      // O que já foi registrado nesta sessão (mais novo) fica por cima do que veio do banco.
      set((s) => ({ log: sanitizeBackupLog({ ...stored, ...s.log }) }))
    } catch (err) {
      console.warn('[GoStage] não foi possível ler o registro das cópias', err)
    }
    if (stopped) return
    // A pasta guardada vale mesmo se o seletor sumir: para copiar, basta o handle e a permissão.
    let stored: unknown = null
    try {
      stored = await options.loadFolder()
    } catch (err) {
      console.warn('[GoStage] não foi possível ler a pasta das cópias', err)
    }
    // Valor estranho no banco (ou nenhum): cópia automática desligada.
    if (stopped || folder !== null || !isFolderHandle(stored)) return
    folder = stored
    set({ folderName: stored.name })
    const access = await folderAccess(stored)
    if (folder !== stored) return
    set({ access })
    markIfStale(useProjectStore.getState().project)
    schedule(0)
  }
  void init()

  return () => {
    stopped = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    job?.abort()
    offUi()
    offPlayback()
    offProject()
    if (runtime === api) runtime = null
  }
}
