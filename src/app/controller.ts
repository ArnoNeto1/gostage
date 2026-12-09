import { AudioEngine } from '../audio/AudioEngine'
import { rowMedia, skippedMediaText } from '../audio/mediaSource'
import { cuesOf, followTarget, loopsBack } from '../domain/lists'
import { withEffectiveFollow } from '../domain/sequence'
import type { Cue, Pad } from '../domain/types'
import { projector } from '../projector/types'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { selectedIn, useUiStore } from '../store/uiStore'
import { useStepStore } from '../store/stepStore'
import { createFireGuard } from './fireGuard'
import { createFollow } from './follow'
import { padSlotOf, type KeyAction } from './hotkeys'
import { startSelectionSync as startListSelectionSync } from './listSelection'
import { topLowerButton } from './lowerText'
import { planMarkedPlay } from './markedPlay'
import { recordPadPlay } from './playLog'
import { firstMusicOf, StepRunner } from './stepRunner'
import { channelsOfList, latestRepeating } from './vampLive'

// Ações de operação ao vivo — usadas igualmente por botões e atalhos de teclado.

const engine = (): AudioEngine => AudioEngine.get()
const project = () => useProjectStore.getState().project
/** As linhas de uma lista, na ordem do roteiro. */
const cuesIn = (listId: string): readonly Cue[] => {
  const p = project()
  return p ? cuesOf(p, listId) : []
}
const activeListId = (): string => useUiStore.getState().activeListId
const selectedOf = (listId: string): string | null => selectedIn(useUiStore.getState(), listId)
/**
 * O alcance de um gesto numa lista no motor: as trocas alinhadas pendentes que ele pode desfazer são só as da
 * mesma lista (trocar de aba ou tocar na Entrada não mexe na troca da Festa). Faixa que saiu do evento (apagada,
 * Desfazer, lista excluída) fica no alcance: a troca para ela se desfaz, como antes.
 */
const sameList =
  (listId: string) =>
  (cueId: string): boolean => {
    const cue = project()?.cues.find((c) => c.id === cueId)
    return cue === undefined || cue.listId === listId
  }

/** A faixa como o motor deve tocá-la: com a emenda do roteiro quando a chave da lista está ligada. */
function effective(cue: Cue): Cue {
  const lists = project()?.lists
  return lists ? withEffectiveFollow(cue, lists) : cue
}

/** Quem executa as linhas no TOCAR (música, Volume, Tocar juntas) e as Esperar, lista por lista. */
const steps = new StepRunner({
  cues: cuesIn,
  findCue: (id) => project()?.cues.find((c) => c.id === id),
  selectedId: selectedOf,
  select: (listId, id) => selectCue(id, listId),
  // Quem entra por cima no Tocar juntas não usa a transição dela (não derruba o próprio grupo).
  playMusic: (cue, overlap) =>
    engine().playCue(effective(overlap ? { ...cue, transition: 'overlap' } : cue), undefined, sameList(cue.listId)),
  liveChannels: () => engine().liveChannels(),
  levelChannel: (id, level, seconds, stopAtZero) => engine().levelChannel(id, level, seconds, stopAtZero),
  notice: (level, message, refId) => engine().notice(level, 'cue', message, refId),
  markDone: (ids) => usePlaybackStore.getState().markPlayed(ids),
  now: () => performance.now(),
  autoFire: (listId) => autoFire(listId),
  publish: (listId, view) => useStepStore.getState().setPending(listId, view),
  showOnScreen: (entry) => projector().show(entry),
  media: (cue) => rowMedia(cue, engine().registry),
  listLabel: (listId) => {
    const lists = project()?.lists ?? []
    return lists.length > 1 ? lists.find((l) => l.id === listId)?.name.trim() || 'Lista' : undefined
  },
  restartId: (listId) => {
    const list = project()?.lists.find((l) => l.id === listId)
    const cues = cuesIn(listId)
    const target = followTarget(cues, cues.length - 1, loopsBack(list))
    return target ? cues[target.index].id : null
  },
})

/** Travas de toque duplo: a do TOCAR, uma só para todas as abas; a dos disparos automáticos, por lista (fireGuard.ts). */
const guard = createFireGuard()

/** A emenda automática, dentro da lista da faixa que sai (ver follow.ts). */
export const { followNext, followCommitted, startAutoFollow } = createFollow({
  steps,
  takeGuard: (listId) => guard.auto(listId),
  spendGuard: (listId) => guard.spend(listId),
  effective,
})

/**
 * Seleciona a próxima de uma lista (da aba aberta, sem `listId`). Só na aba aberta pré-carrega o áudio
 * no motor: num Tocar juntas, a 1ª música com áudio do grupo; Volume e Esperar não têm o que pré-carregar.
 */
export function selectCue(id: string | null, listId: string = activeListId()): void {
  const list = cuesIn(listId)
  const index = id === null ? -1 : list.findIndex((c) => c.id === id)
  useUiStore.getState().selectCue(index >= 0 ? list[index].id : null, listId)
  if (listId !== activeListId()) return
  const music = firstMusicOf(list, index)
  engine().armCue(music ? effective(music) : null, sameList(listId))
}

/**
 * Abre a aba de uma lista: o TOCAR passa a disparar a próxima dela. No motor, só arma essa próxima; o
 * que toca segue tocando, e a espera de outra lista segue contando.
 */
export function setActiveList(id: string): void {
  if (!project()?.lists.some((l) => l.id === id)) return
  useUiStore.getState().setActiveList(id)
  selectCue(useUiStore.getState().selectedCueId)
}

export function selectRelative(delta: 1 | -1): void {
  const list = cuesIn(activeListId())
  if (list.length === 0) return
  const index = list.findIndex((c) => c.id === useUiStore.getState().selectedCueId)
  const target = index < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, index + delta))
  selectCue(list[target].id)
}

/**
 * GO: dispara a próxima da aba aberta e avança a seleção dela (`null` no fim da lista; com o recomeçar, o começo).
 * Cue sem áudio é pulada com aviso, para o evento não travar nela.
 * Com uma faixa da aba aberta repetindo um trecho, o TOCAR só sai da repetição (da mais recente), sem tocar nem mudar a
 * seleção; o seguinte toca a próxima. Só conta a que se ouve: pausada, ou muda ou pausada pelo Abaixar, ela segue
 * como está e o TOCAR toca a próxima (`latestRepeating`). O passador de slides vem por aqui; a emenda e o Tocar
 * juntas, não.
 */
export function go(): boolean {
  const listId = activeListId()
  const repeating = latestRepeating(channelsOfList(engine().getSnapshot().channels, project()?.cues ?? [], listId))
  if (repeating) {
    if (!guard.manualExit(listId)) return false
    engine().exitVamp(repeating.id)
    return true
  }
  if (!guard.manual(listId)) return false
  const index = cuesIn(listId).findIndex((c) => c.id === useUiStore.getState().selectedCueId)
  if (index < 0) return false
  return steps.fireLine(listId, index)
}

/** Fim da Esperar: TOCAR automático no alvo da lista dela, com a trava da lista (a saída da repetição e o TOCAR
 * de outra aba não seguram; outro disparo da lista no mesmo instante cancela com aviso). Nunca `go()`: ele sairia de um Repetir trecho
 * em vez de tocar. Vale com outra aba aberta. */
function autoFire(listId: string): boolean {
  if (!guard.auto(listId)) {
    // A espera já acabou no runner: só avisa que a de baixo não tocou.
    engine().notice('info', 'cue', 'A espera foi cancelada: outro disparo no mesmo instante')
    return false
  }
  const index = cuesIn(listId).findIndex((c) => c.id === selectedOf(listId))
  return index >= 0 && steps.fireLine(listId, index)
}

/** O Cancelar da Esperar pendente: nada toca sozinho e a seleção fica onde está. */
export const cancelWait = (listId?: string): void => steps.cancel(listId)

/** Liga a Esperar ao fim de disparo do motor e às trocas de seleção e de evento. Retorna o que desliga. */
export function startSteps(): () => void {
  engine().setChannelEndHandler((_cueId, channelId, cut) => steps.channelEnded(channelId, cut))
  const offUi = useUiStore.subscribe((state, prev) => {
    if (state.selectedCueId === prev.selectedCueId && state.listSelection === prev.listSelection) return
    // Trocar de aba não muda a próxima de nenhuma lista: nada cancela.
    const ids = new Set([...Object.keys(state.listSelection), ...Object.keys(prev.listSelection), state.activeListId, prev.activeListId])
    for (const id of ids) {
      const now = selectedIn(state, id)
      if (now !== selectedIn(prev, id)) steps.selectionChanged(id, now)
    }
  })
  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) steps.cancel()
    // Lista excluída: as linhas dela somem e a espera dela cancela.
    else if (state.project?.cues !== prev.project?.cues || state.project?.lists !== prev.project?.lists) steps.cuesChanged()
  })
  return () => {
    engine().setChannelEndHandler(null)
    offUi()
    offProject()
    steps.dispose()
  }
}

/** Toca uma cue fora da sequência (botão ▶ da linha). Não mexe na seleção. */
export function playNow(cue: Cue): void {
  engine().playCue(effective(cue), undefined, sameList(cue.listId))
}

/** ▶ de um Volume ou de um Tocar juntas: executa o passo fora da sequência, sem mexer na seleção. */
export function playStepNow(cueId: string): void {
  const cue = project()?.cues.find((c) => c.id === cueId)
  if (cue) steps.runNow(cue.listId, cueId)
}

/**
 * "Tocar juntas": dispara as faixas marcadas da aba aberta no mesmo instante (regras em `planMarkedPlay`). Avisa as
 * sem áudio, pula a próxima do TOCAR se ela era do grupo e limpa as marcas, para um segundo toque não
 * repetir o grupo. Com menos de duas marcadas, nada muda.
 */
export function playMarked(): boolean {
  const ui = useUiStore.getState()
  const plan = planMarkedPlay(cuesIn(ui.activeListId), new Set(ui.markedCueIds), ui.selectedCueId, (cue) => rowMedia(cue, engine().registry))
  if (plan.play.length === 0 && plan.skipped.length === 0) return false
  // Mesma trava do TOCAR: um Espaço (ou o passador) logo depois não dispara a próxima por cima do
  // grupo, e o grupo não sai por cima de um TOCAR recém-apertado. Na trava, as marcas ficam.
  if (!guard.manual(ui.activeListId)) return false
  for (const cue of plan.skipped) engine().notice('warning', 'cue', skippedMediaText(cue, rowMedia(cue, engine().registry)), cue.id)
  let started = false
  for (const cue of plan.play) if (engine().playCue(effective(cue), undefined, sameList(ui.activeListId)) !== null) started = true
  if (plan.nextSelectedId !== undefined) selectCue(plan.nextSelectedId)
  ui.clearMarked()
  return started
}

export const duckToggle = (): void => engine().toggleDuck()
export const duckPress = (): void => engine().setDuck(true)
export const duckRelease = (): void => engine().setDuck(false)
/** Abaixar e parar tudo: o fade que para a música (era o "Abaixar tudo" de antes). */
export function fadeAll(): void {
  steps.cancel() // a Esperar cancela antes de o motor parar (também no Parar tudo)
  engine().fadeAll()
  // Vídeos e sequências saem: o telão vai para a tela fixa junto com o fade do som.
  projector().clearAll((project()?.settings.fadeAllDuration ?? 0) * 1000)
}
export const lowerAll = (): void => engine().lowerAll()
export const raiseAll = (): void => engine().raiseAll()

/** Abaixar tudo / Subir tudo pelo estado: com alguma faixa que pode subir, sobe; senão, abaixa. */
export function lowerOrRaiseAll(): void {
  if (topLowerButton(usePlaybackStore.getState().engine.channels).action === 'raise') raiseAll()
  else lowerAll()
}
export function panic(): void {
  steps.cancel()
  engine().panic()
  projector().clearAll()
}

/** Dispara um pad (latência mínima; o modo do pad decide sobrepor, recomeçar ou desligar). */
export function triggerPad(pad: Pad): void {
  if (!pad.assetId) return
  const action = engine().triggerPad(pad)
  // A tecla que desliga um efeito liga/desliga não é uma execução nova.
  if (action === 'start' || action === 'restart') recordPadPlay(pad)
}

/** Atalho 1–9, 0, Q, W: dispara o pad daquele slot no banco que está à mostra. */
export function triggerPadSlot(slot: number): void {
  const bank = useUiStore.getState().padBank
  const pad = useProjectStore.getState().project?.pads.find((p) => p.bank === bank && p.slot === slot)
  if (pad) triggerPad(pad)
}

/** Desfaz ou refaz e avisa o que foi. */
function travelHistory(move: () => string | null, done: string): boolean {
  const ui = useUiStore.getState()
  const label = move()
  if (label === null) return false
  // O aviso deste passo vai para o alto, mesmo se um igual ainda estiver na tela (desfazer, refazer
  // e desfazer de novo a mesma coisa).
  const message = `${done}: ${label}`
  for (const toast of ui.toasts) if (toast.message === message) ui.dismissToast(toast.id)
  ui.pushToast('info', message)
  return true
}

/** Desfazer (botão do roteiro e Ctrl+Z). */
export const undoEdit = (): boolean => travelHistory(useProjectStore.getState().undo, 'Desfeito')

/** Refazer (botão do roteiro, Ctrl+Y e Ctrl+Shift+Z). */
export const redoEdit = (): boolean => travelHistory(useProjectStore.getState().redo, 'Refeito')

/**
 * Ctrl+P: abre o "Imprimir roteiro" (a impressão do navegador pausaria o app inteiro). Com outra
 * janela ou um editor aberto, o atalho só é engolido.
 */
export function openPrintSheet(): boolean {
  const ui = useUiStore.getState()
  if (ui.dialog !== null || ui.editingCueId !== null || ui.editingPadId !== null || ui.library !== null) return false
  if (!useProjectStore.getState().project) return false
  ui.openDialog('print')
  return true
}

/** Despacha uma ação de teclado já validada pelos atalhos (ver hotkeys.ts). */
export function dispatchKeyAction(action: KeyAction): void {
  const slot = padSlotOf(action)
  if (slot !== null) {
    triggerPadSlot(slot)
    return
  }
  switch (action) {
    case 'go':
      go()
      break
    case 'panic':
      panic()
      break
    case 'lowerRaiseAll':
      lowerOrRaiseAll()
      break
    case 'lowerStopAll':
      fadeAll()
      break
    case 'duckToggle':
      duckToggle()
      break
    case 'duckPress':
      duckPress()
      break
    case 'duckRelease':
      duckRelease()
      break
    case 'selectNext':
      selectRelative(1)
      break
    case 'selectPrev':
      selectRelative(-1)
      break
    case 'help':
      useUiStore.getState().openDialog('shortcuts')
      break
    case 'undo':
      undoEdit()
      break
    case 'redo':
      redoEdit()
      break
    case 'print':
      openPrintSheet()
      break
    case 'projectorBlank':
      projector().toggleBlank()
      break
  }
}

/** Mantém válida a próxima de cada lista e pré-armada a da aba aberta (ver listSelection.ts). */
export const startSelectionSync = (): (() => void) => startListSelectionSync({ selectCue, setActiveList })
