import { AudioEngine } from '../audio/AudioEngine'
import { isAlignedPlan, type FollowDue } from '../audio/followPlan'
import { rowMedia, skippedMediaText } from '../audio/mediaSource'
import { cuesOf, followTarget, loopsBack } from '../domain/lists'
import { effectiveFollow } from '../domain/sequence'
import { isStep } from '../domain/steps'
import type { Cue, Project } from '../domain/types'
import { useProjectStore } from '../store/projectStore'
import { selectedIn, useUiStore } from '../store/uiStore'
import type { Fired, StepRunner } from './stepRunner'

// "Emendar na próxima" e o compromisso da troca alinhada. A emenda acontece dentro da lista da faixa
// que sai, esteja a aba dela aberta ou não, e anda a seleção daquela lista.

const engine = (): AudioEngine => AudioEngine.get()

/** O que o controlador empresta à emenda: o executor das linhas, a trava do TOCAR e a faixa efetiva. */
export interface FollowDeps {
  steps: Pick<StepRunner, 'advanceAfter'>
  /** Trava de um disparo automático da lista (só um disparo da mesma lista segura). `false` = barrado. */
  takeGuard(listId: string): boolean
  /** O motor já confirmou a troca da lista: a trava dela é consumida, sem barrar nada. */
  spendGuard(listId: string): void
  /** A faixa como o motor deve tocá-la (com a emenda da lista). */
  effective(cue: Cue): Cue
}

/** Para onde a emenda de uma faixa vai: a lista dela, as linhas da lista e a próxima. */
export interface FollowStep {
  listId: string
  cues: readonly Cue[]
  /** A faixa que sai, nas linhas da lista. */
  index: number
  next: Cue
  nextIndex: number
  /** Recomeçar: a última música volta para a primeira música com áudio da lista. */
  wrap: boolean
}

/**
 * A emenda da faixa `cueId` dentro da lista dela. Só vale para a próxima guardada da lista (o operador
 * não mudou o plano); no recomeçar, a lista está no fim (ou a próxima guardada já é a primeira música).
 * `null` = não emenda: faixa ou lista fora do evento, fim da lista sem recomeçar, outra próxima escolhida.
 */
export function followStepOf(project: Project | null | undefined, cueId: string): FollowStep | null {
  const cue = project?.cues.find((c) => c.id === cueId)
  const list = cue && project?.lists.find((l) => l.id === cue.listId)
  if (!project || !cue || !list) return null
  const cues = cuesOf(project, list.id)
  const index = cues.findIndex((c) => c.id === cueId)
  const target = followTarget(cues, index, loopsBack(list))
  if (!target) return null
  const next = cues[target.index]
  const selected = selectedIn(useUiStore.getState(), list.id)
  if (selected !== next.id && !(target.wrap && selected === null)) return null
  return { listId: list.id, cues, index, next, nextIndex: target.index, wrap: target.wrap }
}

/** O que um disparo da sequência deixou soando (para quem vem depois dele). */
const firedNow = (name: string, channelId: string | null): Fired => ({
  channels: channelId === null ? [] : [channelId],
  busyUntil: performance.now(),
  name,
})

export function createFollow(deps: FollowDeps) {
  /**
   * "Emendar na próxima": perto do fim de uma faixa com a opção ligada, o motor avisa e a faixa
   * seguinte da lista dela entra sozinha, em transição cruzada. É um TOCAR automático, com as mesmas
   * travas: só vale se a seguinte ainda for a próxima guardada da lista (o operador não mudou o plano) e
   * respeita a trava de toque duplo da lista (TOCAR apertado junto com a emenda não pula duas faixas; o
   * TOCAR de outra aba não segura a emenda).
   * Com "Recomeçar do início ao terminar" na lista, a última música entra na primeira música com áudio.
   * O plano da troca inteligente só vale para a faixa para quem foi feito: se a próxima mudou depois
   * dele, a próxima de agora entra sem plano, na duração avisada.
   * Plano alinhado (na batida, corte na batida): a seleção NÃO anda aqui — armar outra cue cancelaria a
   * troca pendente e a trava de toque duplo ficaria presa antes da hora. Quem anda é `followCommitted`,
   * quando o motor confirma o compromisso.
   * Um TOCAR que só saiu da repetição do trecho não segura a emenda (senão a faixa acabaria em silêncio);
   * a emenda segura a lista: um TOCAR logo depois dela, na mesma lista, continua barrado.
   */
  function followNext(fromCueId: string, fromChannelId: string, due: FollowDue): boolean {
    const project = useProjectStore.getState().project
    const step = followStepOf(project, fromCueId)
    if (!project || !step) return false
    const { next } = step
    // Um passo logo abaixo não entra pela emenda: ele espera o TOCAR.
    if (isStep(next)) return false
    // A emenda vale pelo ajuste de agora: "Desligar sequência" (ou desligar a emenda da faixa) com ela
    // tocando cancela a emenda dela, embora o motor tenha guardado o ajuste de quando ela começou.
    if (!effectiveFollow(step.cues[step.index], project.lists).autoFollow) return false
    const plan = due.plan?.nextCueId === next.id ? due.plan : null
    // Vídeo que não está neste computador: pulado como música sem áudio (a emenda não trava nele).
    const media = rowMedia(next, engine().registry)
    if (plan && isAlignedPlan(plan) && media === 'ready') {
      return engine().playCue(deps.effective(next), { from: fromChannelId, crossfade: due.crossfade, plan }) !== null
    }
    if (!deps.takeGuard(step.listId)) return false
    if (media !== 'ready') {
      engine().notice('warning', 'cue', skippedMediaText(next, media), next.id)
      deps.steps.advanceAfter(step.listId, step.nextIndex, firedNow(next.name, null))
      return false
    }
    const channel = engine().playCue(deps.effective(next), { from: fromChannelId, crossfade: due.crossfade, plan })
    if (channel === null) return false
    deps.steps.advanceAfter(step.listId, step.nextIndex, firedNow(next.name, channel))
    return true
  }

  /**
   * Compromisso da troca alinhada: a próxima (`cueId`) vai soar em instantes. Agora a seleção da lista
   * dela anda para a seguinte (`null` no fim da lista), com a trava de toque duplo — se o operador já
   * escolheu outra cue, nada muda. O motor já confirmou: a trava é consumida, mas não segura a seleção
   * (ocupada, a seleção ficaria em uma faixa que já toca, e o próximo TOCAR a repetiria).
   */
  function followCommitted(cueId: string): void {
    const project = useProjectStore.getState().project
    const cue = project?.cues.find((c) => c.id === cueId)
    const list = cue && project?.lists.find((l) => l.id === cue.listId)
    if (!project || !cue || !list) return
    deps.spendGuard(list.id)
    const cues = cuesOf(project, list.id)
    const index = cues.findIndex((c) => c.id === cueId)
    const selected = selectedIn(useUiStore.getState(), list.id)
    // Recomeçar: a lista estava no fim e a primeira música entrou pela emenda da última.
    const wrapped = selected === null && followTarget(cues, cues.length - 1, loopsBack(list))?.index === index
    if (selected !== cueId && !wrapped) return
    // O canal confirmado: o último desta cue entre os vivos (a próxima escondida já apareceu).
    const channel = engine().liveChannels().filter((ch) => ch.cueId === cueId).at(-1)
    deps.steps.advanceAfter(list.id, index, firedNow(cue.name, channel?.id ?? null))
  }

  /** Liga a emenda automática do motor ao roteiro. Retorna a função que desliga. */
  function startAutoFollow(): () => void {
    engine().setFollowHandler((cueId, channelId, due) => {
      followNext(cueId, channelId, due)
    })
    engine().setFollowCommitHandler(followCommitted)
    return () => {
      engine().setFollowHandler(null)
      engine().setFollowCommitHandler(null)
    }
  }

  return { followNext, followCommitted, startAutoFollow }
}
