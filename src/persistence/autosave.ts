import type { Project } from '../domain/types'
import { useProjectStore } from '../store/projectStore'
import { saveProject } from './projectRepo'

const DEBOUNCE_MS = 400

let timer: ReturnType<typeof setTimeout> | null = null
let pending: Project | null = null
let writes: Promise<void> = Promise.resolve()
let unsubscribe: (() => void) | null = null

function schedule(project: Project): void {
  pending = project
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void flushAutosave()
  }, DEBOUNCE_MS)
}

/** Grava já o que estiver pendente. Escritas são serializadas (nunca fora de ordem). */
export function flushAutosave(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  const project = pending
  pending = null
  if (project) {
    writes = writes
      .then(() => saveProject(project))
      .then(
        () => {
          if (pending === null && timer === null) useProjectStore.getState().setSaveStatus('saved')
        },
        (err: unknown) => {
          console.error('[StageCue] falha ao salvar o evento', err)
          useProjectStore.getState().setSaveStatus('error')
        },
      )
  }
  return writes
}

const onPageHide = (): void => {
  void flushAutosave()
}

const onVisibilityChange = (): void => {
  if (document.visibilityState === 'hidden') void flushAutosave()
}

/** Observa o projeto e grava no IndexedDB (debounce 400 ms; flush ao ocultar/fechar a aba). */
export function startAutosave(): () => void {
  if (unsubscribe) return stopAutosave
  unsubscribe = useProjectStore.subscribe((state, prev) => {
    if (state.revision !== prev.revision && state.project) schedule(state.project)
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  return stopAutosave
}

export function stopAutosave(): void {
  unsubscribe?.()
  unsubscribe = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', onPageHide)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
