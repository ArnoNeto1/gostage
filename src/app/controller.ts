import { AudioEngine } from '../audio/AudioEngine'
import { CUE_DEBOUNCE_MS } from '../audio/constants'
import { createTriggerGuard } from '../audio/decisions'
import { isAlignedPlan, type FollowDue } from '../audio/followPlan'
import { effectiveFollow, withEffectiveFollow } from '../domain/sequence'
import { isStep } from '../domain/steps'
import type { Cue, Pad } from '../domain/types'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useStepStore } from '../store/stepStore'
import { useUiStore } from '../store/uiStore'
import { padSlotOf, type KeyAction } from './hotkeys'
import { topLowerButton } from './lowerText'
import { planMarkedPlay } from './markedPlay'
import { recordPadPlay } from './playLog'
import { firstMusicOf, StepRunner, type Fired } from './stepRunner'
import { latestRepeating } from './vampLive'

// Ações de operação ao vivo — usadas igualmente por botões e atalhos de teclado.

const engine = (): AudioEngine => AudioEngine.get()
const currentCues = (): readonly Cue[] => useProjectStore.getState().project?.cues ?? []

/** A faixa como o motor deve tocá-la: com a emenda do roteiro quando a chave do evento está ligada. */
function effective(cue: Cue): Cue {
  const settings = useProjectStore.getState().project?.settings
  return settings ? withEffectiveFollow(cue, settings) : cue
}

/** Quem executa as linhas no TOCAR (música, Volume, Tocar juntas) e as Esperar. */
const steps = new StepRunner({
  cues: currentCues,
  selectedId: () => useUiStore.getState().selectedCueId,
  select: (id) => selectCue(id),
  // Quem entra por cima no Tocar juntas não usa a transição dela (não derruba o próprio grupo).
  playMusic: (cue, overlap) => engine().playCue(effective(overlap ? { ...cue, transition: 'overlap' } : cue)),
  liveChannels: () => engine().liveChannels(),
  levelChannel: (id, level, seconds, stopAtZero) => engine().levelChannel(id, level, seconds, stopAtZero),
  notice: (level, message, refId) => engine().notice(level, 'cue', message, refId),
  markDone: (ids) => usePlaybackStore.getState().markPlayed(ids),
  now: () => performance.now(),
  autoFire: () => autoFire(),
  publish: (view) => useStepStore.getState().setPending(view),
})

/** O que um disparo da sequência deixou soando (para quem vem depois dele). */
const firedNow = (name: string, channelId: string | null): Fired => ({
  channels: channelId === null ? [] : [channelId],
  busyUntil: performance.now(),
  name,
})

/** GO tem trava própria: dois toques em 400 ms disparam UMA cue — nunca a atual e a seguinte. */
const goGuard = createTriggerGuard(CUE_DEBOUNCE_MS)
/** Quem gastou a trava por último foi um TOCAR que só saiu da repetição do trecho (não tocou nada). */
let guardSpentByExit = false

/**
 * Seleciona o alvo do próximo GO e já pré-carrega o áudio dele no motor. Num Tocar juntas, a 1ª música
 * com áudio do grupo; Volume e Esperar não têm o que pré-carregar.
 */
export function selectCue(id: string | null): void {
  const list = currentCues()
  const index = id === null ? -1 : list.findIndex((c) => c.id === id)
  const music = firstMusicOf(list, index)
  useUiStore.getState().selectCue(index >= 0 ? list[index].id : null)
  engine().armCue(music ? effective(music) : null)
}

export function selectRelative(delta: 1 | -1): void {
  const list = currentCues()
  if (list.length === 0) return
  const index = list.findIndex((c) => c.id === useUiStore.getState().selectedCueId)
  const target = index < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, index + delta))
  selectCue(list[target].id)
}

/**
 * GO: dispara a cue selecionada e avança a seleção para a próxima (`null` no fim do roteiro).
 * Cue sem áudio é pulada com aviso, para o evento não travar nela.
 * Com uma faixa repetindo um trecho, o TOCAR só sai da repetição (da mais recente), sem tocar nem mudar a
 * seleção; o seguinte toca a próxima. Só conta a que se ouve: pausada, ou muda ou pausada pelo Abaixar, ela segue
 * como está e o TOCAR toca a próxima (`latestRepeating`). O passador de slides vem por aqui; a emenda e o Tocar
 * juntas, não.
 */
export function go(): boolean {
  if (!goGuard('go')) return false
  const repeating = latestRepeating(engine().getSnapshot().channels)
  guardSpentByExit = repeating !== null
  if (repeating) {
    engine().exitVamp(repeating.id)
    return true
  }
  const index = currentCues().findIndex((c) => c.id === useUiStore.getState().selectedCueId)
  if (index < 0) return false
  return steps.fireLine(index)
}

/**
 * "Emendar na próxima": perto do fim de uma faixa com a opção ligada, o motor avisa e a faixa
 * seguinte do roteiro entra sozinha, em transição cruzada. É um TOCAR automático, com as mesmas
 * travas: só vale se a seguinte ainda for a selecionada (o operador não mudou o plano) e respeita
 * a trava de toque duplo (TOCAR apertado junto com a emenda não pula duas faixas).
 * O plano da troca inteligente só vale para a faixa para quem foi feito: se a próxima mudou depois
 * dele, a próxima de agora entra sem plano, na duração avisada.
 * Plano alinhado (na batida, corte na batida): a seleção NÃO anda aqui — armar outra cue cancelaria a
 * troca pendente e a trava de toque duplo ficaria presa antes da hora. Quem anda é `followCommitted`,
 * quando o motor confirma o compromisso.
 * Se quem gastou a trava foi um TOCAR que só saiu da repetição do trecho, a emenda passa (senão a faixa
 * acabaria em silêncio) e renova a trava: um TOCAR logo depois dela continua barrado.
 */
export function followNext(fromCueId: string, fromChannelId: string, due: FollowDue): boolean {
  const list = currentCues()
  const index = list.findIndex((c) => c.id === fromCueId)
  const next = index >= 0 ? list[index + 1] : undefined
  if (!next || useUiStore.getState().selectedCueId !== next.id) return false
  // Um passo logo abaixo não entra pela emenda: ele espera o TOCAR.
  if (isStep(next)) return false
  // A emenda vale pelo ajuste de agora: "Desligar sequência" (ou desligar a emenda da faixa) com ela
  // tocando cancela a emenda dela, embora o motor tenha guardado o ajuste de quando ela começou.
  const settings = useProjectStore.getState().project?.settings
  if (settings && !effectiveFollow(list[index], settings).autoFollow) return false
  const plan = due.plan?.nextCueId === next.id ? due.plan : null
  if (plan && isAlignedPlan(plan) && next.assetId) {
    return engine().playCue(effective(next), { from: fromChannelId, crossfade: due.crossfade, plan }) !== null
  }
  if (!goGuard('go')) {
    if (!guardSpentByExit) return false
    goGuard.mark('go')
  }
  guardSpentByExit = false
  if (!next.assetId) {
    engine().notice('warning', 'cue', `"${next.name}" não tem áudio e foi pulada`, next.id)
    steps.advanceAfter(index + 1, firedNow(next.name, null))
    return false
  }
  const channel = engine().playCue(effective(next), { from: fromChannelId, crossfade: due.crossfade, plan })
  if (channel === null) return false
  steps.advanceAfter(index + 1, firedNow(next.name, channel))
  return true
}

/** Fim da Esperar: TOCAR automático no alvo, com a trava (a saída da repetição passa, como na emenda; outro
 * disparo no mesmo instante cancela com aviso). Nunca `go()`: ele sairia de um Repetir trecho em vez de tocar. */
function autoFire(): boolean {
  if (!goGuard('go')) {
    if (!guardSpentByExit) {
      // A espera já acabou no runner: só avisa que a de baixo não tocou.
      engine().notice('info', 'cue', 'A espera foi cancelada: outro disparo no mesmo instante')
      return false
    }
    goGuard.mark('go')
  }
  guardSpentByExit = false
  const index = currentCues().findIndex((c) => c.id === useUiStore.getState().selectedCueId)
  return index >= 0 && steps.fireLine(index)
}

/** O Cancelar da Esperar pendente: nada toca sozinho e a seleção fica onde está. */
export const cancelWait = (): void => steps.cancel()

/** Liga a Esperar ao fim de disparo do motor e às trocas de seleção e de evento. Retorna o que desliga. */
export function startSteps(): () => void {
  engine().setChannelEndHandler((_cueId, channelId, cut) => steps.channelEnded(channelId, cut))
  const offUi = useUiStore.subscribe((state, prev) => {
    if (state.selectedCueId !== prev.selectedCueId) steps.selectionChanged(state.selectedCueId)
  })
  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) steps.cancel()
    else if (state.project?.cues !== prev.project?.cues) steps.cuesChanged()
  })
  return () => {
    engine().setChannelEndHandler(null)
    offUi()
    offProject()
    steps.dispose()
  }
}

/**
 * Compromisso da troca alinhada: a próxima (`cueId`) vai soar em instantes. Agora a seleção anda para
 * a seguinte (`null` no fim do roteiro), com a trava de toque duplo — se o operador já escolheu outra
 * cue, nada muda. O motor já confirmou: a trava é consumida, mas não segura a seleção (ocupada, a
 * seleção ficaria em uma faixa que já toca, e o próximo TOCAR a repetiria).
 */
export function followCommitted(cueId: string): void {
  goGuard('go')
  guardSpentByExit = false
  if (useUiStore.getState().selectedCueId !== cueId) return
  const list = currentCues()
  const index = list.findIndex((c) => c.id === cueId)
  if (index < 0) return
  // O canal confirmado: o último desta cue entre os vivos (a próxima escondida já apareceu).
  const channel = engine().liveChannels().filter((ch) => ch.cueId === cueId).at(-1)
  steps.advanceAfter(index, firedNow(list[index].name, channel?.id ?? null))
}

/** Liga a emenda automática do motor ao roteiro. Retorna a função que desliga. */
export function startAutoFollow(): () => void {
  engine().setFollowHandler((cueId, channelId, due) => {
    followNext(cueId, channelId, due)
  })
  engine().setFollowCommitHandler(followCommitted)
  return () => {
    engine().setFollowHandler(null)
    engine().setFollowCommitHandler(null)
  }
}

/** Toca uma cue fora da sequência (botão ▶ da linha). Não mexe na seleção. */
export function playNow(cue: Cue): void {
  engine().playCue(effective(cue))
}

/** ▶ de um Volume ou de um Tocar juntas: executa o passo fora da sequência, sem mexer na seleção. */
export function playStepNow(cueId: string): void {
  steps.runNow(cueId)
}

/**
 * "Tocar juntas": dispara as faixas marcadas no mesmo instante (regras em `planMarkedPlay`). Avisa as
 * sem áudio, pula a próxima do TOCAR se ela era do grupo e limpa as marcas, para um segundo toque não
 * repetir o grupo. Com menos de duas marcadas, nada muda.
 */
export function playMarked(): boolean {
  const ui = useUiStore.getState()
  const plan = planMarkedPlay(currentCues(), new Set(ui.markedCueIds), ui.selectedCueId)
  if (plan.play.length === 0 && plan.skipped.length === 0) return false
  // Mesma trava do TOCAR: um Espaço (ou o passador) logo depois não dispara a próxima por cima do
  // grupo, e o grupo não sai por cima de um TOCAR recém-apertado. Na trava, as marcas ficam.
  if (!goGuard('go')) return false
  guardSpentByExit = false
  for (const cue of plan.skipped) engine().notice('warning', 'cue', `"${cue.name}" não tem áudio e foi pulada`, cue.id)
  let started = false
  for (const cue of plan.play) if (engine().playCue(effective(cue)) !== null) started = true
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
  }
}

/**
 * Mantém a seleção válida e a próxima cue pré-armada:
 * evento aberto → seleciona a 1ª cue; cue selecionada apagada → a que ocupou o lugar dela;
 * trim/arquivo da selecionada mudou → re-arma; motor ligou → arma.
 */
export function startSelectionSync(): () => void {
  let lastCues: readonly Cue[] = currentCues()

  const sync = (): void => {
    const list = currentCues()
    const selected = useUiStore.getState().selectedCueId
    if (selected === null) {
      if (lastCues.length === 0 && list.length > 0) selectCue(list[0].id)
    } else if (!list.some((c) => c.id === selected)) {
      const oldIndex = lastCues.findIndex((c) => c.id === selected)
      const fallback = list.length > 0 ? list[Math.min(Math.max(oldIndex, 0), list.length - 1)] : null
      selectCue(fallback ? fallback.id : null)
    } else {
      selectCue(selected) // armCue ignora se nada relevante mudou
    }
    lastCues = list
  }

  const offProject = useProjectStore.subscribe((state, prev) => {
    if (state.project?.id !== prev.project?.id) {
      lastCues = currentCues()
      selectCue(lastCues.length > 0 ? lastCues[0].id : null)
      // As marcas do "Tocar juntas" são só da tela: não atravessam a troca de evento.
      useUiStore.getState().clearMarked()
      return
    }
    if (state.project?.cues !== prev.project?.cues) sync()
  })
  const offPlayback = usePlaybackStore.subscribe((state, prev) => {
    if (state.engine.ready && !prev.engine.ready) selectCue(useUiStore.getState().selectedCueId)
  })
  if (lastCues.length > 0 && useUiStore.getState().selectedCueId === null) selectCue(lastCues[0].id)

  return () => {
    offProject()
    offPlayback()
  }
}
