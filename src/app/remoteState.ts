import { AudioEngine } from '../audio/AudioEngine'
import { isPreviewId } from '../audio/decisions'
import { createChannelTiming, type ChannelInfo, type VampState } from '../audio/types'
import { goButtonText } from '../components/cues/liveText'
import { cuesOf } from '../domain/lists'
import { isStep, lineNumber } from '../domain/steps'
import type { MicState, RemoteState } from '../remote/protocol'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useStepStore } from '../store/stepStore'
import { useUiStore } from '../store/uiStore'
import { topLowerButton } from './lowerText'
import { channelsOfList, liveVampState } from './vampLive'

// O estado que o celular mostra, montado dos mesmos dados do GoButton e do cabeçalho (testado em tests/remoteState.test.ts).

export interface RemoteStateInput {
  ready: boolean
  hasCue: boolean
  index: number
  total: number
  kind?: 'music' | 'step'
  vamp: VampState
  listName?: string
  channels: readonly ChannelInfo[]
  /** cueId → segundos até o fim (`Infinity` = duração desconhecida). */
  timings: Readonly<Record<string, number>>
  /** cueId → número da linha na lista ("04"). */
  cueNumbers: Readonly<Record<string, string>>
  /** Instante (Date.now()) em que a Esperar da aba aberta dispara; `null` sem espera contando. */
  waitUntil: number | null
  duckActive: boolean
  duckAuto: boolean
  duckHeld: boolean
}

/** O microfone: segurado > automático (voz) > ligado > desligado, a mesma precedência do botão. */
function micState(i: Pick<RemoteStateInput, 'duckActive' | 'duckAuto' | 'duckHeld'>): MicState {
  if (i.duckHeld) return 'held'
  if (i.duckAuto) return 'auto'
  return i.duckActive ? 'on' : 'off'
}

/** A faixa do roteiro mais recente que toca (a prévia do fone fica de fora). */
function latestPlaying(channels: readonly ChannelInfo[]): ChannelInfo | null {
  let latest: ChannelInfo | null = null
  for (const ch of channels) {
    if (ch.status !== 'playing' || isPreviewId(ch.cueId)) continue
    if (!latest || ch.startedAt >= latest.startedAt) latest = ch
  }
  return latest
}

export function buildRemoteState(input: RemoteStateInput, now: number): RemoteState {
  const go = goButtonText(input)
  const cur = latestPlaying(input.channels)
  const remaining = cur ? input.timings[cur.cueId] : undefined
  return {
    v: 1,
    ready: input.ready,
    go,
    playing: cur
      ? {
          name: cur.name,
          number: input.cueNumbers[cur.cueId] ?? '',
          remaining: remaining === undefined || !Number.isFinite(remaining) ? null : remaining,
        }
      : null,
    wait: input.waitUntil === null ? null : { until: input.waitUntil },
    lower: topLowerButton(input.channels).action,
    lowerEnabled: input.ready,
    mic: micState(input),
    hostTime: now,
  }
}

/** Lê os stores e o motor e monta o estado agora (os mesmos seletores do GoButton). */
export function currentRemoteState(): RemoteState {
  const { engine } = usePlaybackStore.getState()
  const project = useProjectStore.getState().project
  const { selectedCueId, activeListId } = useUiStore.getState()
  const list = project ? cuesOf(project, activeListId) : []
  const index = selectedCueId ? list.findIndex((c) => c.id === selectedCueId) : -1
  const cue = index >= 0 ? list[index] : undefined
  const activeList = project?.lists.find((l) => l.id === activeListId)
  // Só com mais de uma lista, como no GoButton.
  const listName = project && project.lists.length > 1 ? activeList?.name.trim() || 'Lista' : undefined
  const vamp = liveVampState(channelsOfList(engine.channels, project?.cues ?? [], activeListId))

  const cueNumbers: Record<string, string> = {}
  list.forEach((c, i) => {
    cueNumbers[c.id] = lineNumber(i)
  })
  const timings: Record<string, number> = {}
  const scratch = createChannelTiming()
  const audio = AudioEngine.get()
  for (const ch of engine.channels) {
    if (ch.status === 'playing' && audio.readChannelTiming(ch.id, scratch)) timings[ch.cueId] = scratch.remaining
  }
  // fireAt está em performance.now(); o celular precisa do relógio do notebook (Date.now()).
  const wait = useStepStore.getState().waits[activeListId]
  const waitUntil = wait && wait.fireAt !== null ? Date.now() + (wait.fireAt - performance.now()) : null

  return buildRemoteState(
    {
      ready: engine.ready,
      hasCue: cue !== undefined,
      index,
      total: list.length,
      kind: cue && isStep(cue) ? 'step' : 'music',
      vamp,
      listName,
      channels: engine.channels,
      timings,
      cueNumbers,
      waitUntil,
      duckActive: engine.duckActive,
      duckAuto: engine.duckAuto,
      duckHeld: engine.duckHeld,
    },
    Date.now(),
  )
}
