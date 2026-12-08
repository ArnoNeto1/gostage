import { create } from 'zustand'
import { AudioEngine } from '../audio/AudioEngine'
import type { FollowPlan } from '../audio/followPlan'
import { planTransition, type TransitionSide } from '../audio/transition/planTransition'
import { createChannelTiming, type ChannelInfo } from '../audio/types'
import { effectiveFollow } from '../domain/sequence'
import type { AssetMeta, Cue } from '../domain/types'
import { useRhythmQueue } from '../services/rhythmQueue'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'
import { followStepOf } from './follow'

// Planos do "Emendar inteligente" das faixas que estão tocando: para cada canal ativo, refaz o plano da
// troca com a próxima da lista da faixa (a mesma da emenda, com o recomeçar) e entrega ao motor só quando ele muda. Roda só em eventos discretos
// (canais, seleção, roteiro, áudios, fila de ritmo), nunca por frame.

/** Planos entregues ao motor: id do canal → plano (a barra do canal mostra onde a troca começa). */
export const useSmartFollow = create<{ plans: Record<string, FollowPlan> }>()(() => ({ plans: {} }))

const ACTIVE: ReadonlySet<ChannelInfo['status']> = new Set(['loading', 'playing', 'paused', 'fading'])
/** Folga para comparar o Trim com a duração (s). */
const TRIM_EPSILON = 0.001

/** Um lado da troca a partir do que a faixa tem marcado (Trim In/Out) e da análise do áudio. */
export function transitionSide(cue: Cue, meta: AssetMeta | undefined): TransitionSide {
  return {
    cueId: cue.id,
    rhythm: meta?.rhythm,
    waveform: meta?.waveform,
    regionStart: cue.trimIn,
    regionEnd: cue.trimOut ?? meta?.duration ?? 0,
    trimmedIn: cue.trimIn > 0,
    trimmedOut: cue.trimOut !== null,
    tag: cue.tag,
  }
}

const samePlan = (a: FollowPlan | null, b: FollowPlan | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.exitAt === b.exitAt &&
    a.crossfade === b.crossfade &&
    a.startAt === b.startAt &&
    a.preroll === b.preroll &&
    a.rate === b.rate &&
    a.nextCueId === b.nextCueId)

/**
 * O plano de um canal que toca. A região de A é a que o canal já tem (um canal que toca não pega mudanças
 * de Trim); B ainda não tocou e vale pelos Trims da faixa. `null` = emenda comum.
 */
function planFor(channel: ChannelInfo, timing: ReturnType<typeof createChannelTiming>): FollowPlan | null {
  const project = useProjectStore.getState()
  const lists = project.project?.lists
  // A próxima guardada da lista da faixa (sem ela, a emenda não entra e não há plano).
  const step = followStepOf(project.project, channel.cueId)
  if (!step || !lists) return null
  const a = step.cues[step.index]
  const b = step.next
  const follow = effectiveFollow(a, lists)
  // "Repetir" do canal (além do da faixa): em loop o motor não emenda, então não há plano.
  if (channel.loop || !follow.autoFollow || !follow.smartFollow || a.loop || a.tag === 'hino') return null
  if (!b.assetId) return null
  if (!AudioEngine.get().readChannelTiming(channel.id, timing)) return null
  const { regionStart, regionEnd } = timing
  if (!Number.isFinite(regionStart) || !Number.isFinite(regionEnd) || regionEnd <= regionStart) return null
  const metaA = a.assetId ? project.assets[a.assetId] : undefined
  const sideA: TransitionSide = {
    ...transitionSide(a, metaA),
    regionStart,
    regionEnd,
    trimmedIn: regionStart > TRIM_EPSILON,
    trimmedOut: regionEnd < (metaA?.duration ?? 0) - TRIM_EPSILON,
  }
  return planTransition(sideA, transitionSide(b, project.assets[b.assetId]), follow.autoFollowSeconds).plan
}

/** Liga a sincronização dos planos aos canais que tocam. Retorna a função que desliga. */
export function startSmartFollowSync(): () => void {
  const timing = createChannelTiming()
  /** O último plano entregue ao motor por canal (`null` = entregue "sem plano"). */
  const delivered = new Map<string, FollowPlan | null>()

  const sync = (): void => {
    const engine = AudioEngine.get()
    const unavailable = useRhythmQueue.getState().unavailable !== null
    const active = usePlaybackStore.getState().engine.channels.filter((c) => ACTIVE.has(c.status))
    const alive = new Set(active.map((c) => c.id))
    for (const id of delivered.keys()) if (!alive.has(id)) delivered.delete(id)
    const current = useSmartFollow.getState().plans
    const plans: Record<string, FollowPlan> = {}
    for (const channel of active) {
      let plan: FollowPlan | null = null
      if (!unavailable) {
        try {
          plan = planFor(channel, timing)
        } catch (error) {
          // Defensivo: uma falha do planejador não pode derrubar os outros assinantes das stores.
          console.error(`[smartFollowSync] falha ao planejar a troca do canal ${channel.id} (faixa ${channel.cueId})`, error)
        }
      }
      // Sem plano e nada entregue antes: o canal já está sem plano, não há o que limpar.
      const before = delivered.has(channel.id) ? delivered.get(channel.id)! : null
      if (samePlan(before, plan)) {
        // Mantém o objeto anterior: nada mudou para a barra do canal.
        if (before) plans[channel.id] = before
        continue
      }
      if (plan) plans[channel.id] = plan
      delivered.set(channel.id, plan)
      engine.setFollowPlan(channel.id, plan)
    }
    const ids = Object.keys(plans)
    if (ids.length !== Object.keys(current).length || ids.some((id) => current[id] !== plans[id])) {
      useSmartFollow.setState({ plans }, true)
    }
  }

  let last = snapshot()
  const onChange = (): void => {
    const now = snapshot()
    if (now.every((value, i) => value === last[i])) return
    last = now
    sync()
  }
  const unsubscribe = [
    usePlaybackStore.subscribe(onChange),
    useUiStore.subscribe(onChange),
    useProjectStore.subscribe(onChange),
    useRhythmQueue.subscribe(onChange),
  ]
  sync()
  return () => {
    for (const off of unsubscribe) off()
    useSmartFollow.setState({ plans: {} }, true)
  }
}

/** O que, ao mudar, pede um novo cálculo (todos valores discretos: nada por frame). */
function snapshot(): unknown[] {
  const project = useProjectStore.getState()
  return [
    channelsKey(),
    useUiStore.getState().selectedCueId,
    // A próxima das outras listas: a emenda de uma lista fora da aba também tem plano.
    useUiStore.getState().listSelection,
    project.project?.cues,
    // Só o que do evento muda a emenda efetiva: as listas (o Geral, como o fader mestre, fica de fora).
    project.project?.lists,
    project.assets,
    useRhythmQueue.getState().unavailable,
  ]
}

/**
 * Só o que o plano de um canal usa dele: id, estado, faixa e Repetir. Volume, níveis, pads e entradas
 * mudam a cada gesto no fader e não pedem recálculo (o array de canais é recriado a cada snapshot).
 */
function channelsKey(): string {
  return usePlaybackStore
    .getState()
    .engine.channels.map((c) => `${c.id}|${c.status}|${c.cueId}|${c.loop ? 1 : 0}`)
    .join(';')
}
