import { cuesOf, DEFAULT_LIST_ID, firstListId } from '../domain/lists'
import type { Cue } from '../domain/types'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { selectedIn, useUiStore } from '../store/uiStore'

// Mantém válida a próxima de cada lista e pré-armada a da aba aberta. Nada aqui toca, para ou abaixa:
// mexer nas listas com som tocando nunca muda o som.

/** As ações do controlador que a sincronização usa (o `selectCue` arma o motor só na aba aberta). */
export interface SelectionActions {
  selectCue(id: string | null, listId: string): void
  setActiveList(id: string): void
}

/**
 * Evento aberto → a aba volta à primeira lista e cada lista seleciona a sua 1ª linha; próxima apagada →
 * a que ocupou o lugar; próxima movida para outra lista → a linha seguinte da origem (no fim, o fim da
 * lista); lista excluída → a próxima dela some e, se era a aba aberta, a aba vai para a primeira lista;
 * trim/arquivo da próxima da aba aberta mudou → re-arma; motor ligou → arma. Retorna o que desliga.
 */
export function startSelectionSync(actions: SelectionActions): () => void {
  /** As linhas de cada lista na última sincronização. */
  let last = new Map<string, readonly Cue[]>()
  const remember = (): void => {
    const project = useProjectStore.getState().project
    last = new Map((project?.lists ?? []).map((l) => [l.id, cuesOf(project!, l.id)]))
  }

  const openEvent = (): void => {
    const project = useProjectStore.getState().project
    const ui = useUiStore.getState()
    ui.resetLists(project ? firstListId(project) : DEFAULT_LIST_ID)
    // As marcas do "Tocar juntas" são só da tela: não atravessam a troca de evento.
    ui.clearMarked()
    remember()
    for (const [listId, cues] of last) actions.selectCue(cues.length > 0 ? cues[0].id : null, listId)
  }

  const sync = (): void => {
    const project = useProjectStore.getState().project
    if (!project) return
    const ids = new Set(project.lists.map((l) => l.id))
    const ui = useUiStore.getState()
    for (const id of Object.keys(ui.listSelection)) if (!ids.has(id) && id !== ui.activeListId) ui.forgetList(id)
    if (!ids.has(ui.activeListId)) {
      const removed = ui.activeListId
      actions.setActiveList(firstListId(project))
      useUiStore.getState().forgetList(removed)
    }
    for (const list of project.lists) {
      const cues = cuesOf(project, list.id)
      const before = last.get(list.id) ?? []
      const selected = selectedIn(useUiStore.getState(), list.id)
      if (selected === null) {
        if (before.length === 0 && cues.length > 0) actions.selectCue(cues[0].id, list.id)
      } else if (!cues.some((c) => c.id === selected)) {
        const oldIndex = Math.max(before.findIndex((c) => c.id === selected), 0)
        const moved = project.cues.some((c) => c.id === selected)
        // Movida para outra lista: a linha seguinte (que ocupou o lugar dela). Apagada: a que ocupou o
        // lugar, ou a última da lista se ela era a última.
        const fallback = moved ? cues[oldIndex] : cues[Math.min(oldIndex, cues.length - 1)]
        actions.selectCue(fallback ? fallback.id : null, list.id)
      } else if (list.id === useUiStore.getState().activeListId) {
        actions.selectCue(selected, list.id) // armCue ignora se nada relevante mudou
      }
    }
    remember()
  }

  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) openEvent()
    else if (state.project?.cues !== prev.project?.cues || state.project?.lists !== prev.project?.lists) sync()
  })
  const offPlayback = usePlaybackStore.subscribe((state, prev) => {
    const ui = useUiStore.getState()
    if (state.engine.ready && !prev.engine.ready) actions.selectCue(ui.selectedCueId, ui.activeListId)
  })
  remember()
  const project = useProjectStore.getState().project
  if (project && !project.lists.some((l) => l.id === useUiStore.getState().activeListId)) {
    actions.setActiveList(firstListId(project))
  }
  for (const [listId, cues] of last) {
    if (cues.length > 0 && selectedIn(useUiStore.getState(), listId) === null) actions.selectCue(cues[0].id, listId)
  }

  return () => {
    offProject()
    offPlayback()
  }
}
