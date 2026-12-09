import type { StepDeps } from '../src/app/stepRunner'
import type { PendingWaitView } from '../src/store/stepStore'
import type { ChannelInfo, ChannelStatus } from '../src/audio/types'
import { createCue } from '../src/domain/defaults'
import { DEFAULT_LIST_ID } from '../src/domain/lists'
import type { Cue, CueStep } from '../src/domain/types'
import type { ScreenEntry } from '../src/projector/screenStack'

// Dublês do runner (tests/stepRunner*.test.ts): sem motor nem stores; gravam as chamadas e o relógio é manual.
// Uma lista só (a `L`): `list` são as linhas dela e `selected`, a próxima dela.

/** A lista das linhas dos dublês. */
export const L = DEFAULT_LIST_ID

export const step = (id: string, s: CueStep): Cue => createCue({ id, name: id, step: s, assetId: null })
export const music = (id: string, name: string, extra: Partial<Cue> = {}): Cue => createCue({ id, name, assetId: 'x', ...extra })
export const channel = (id: string, cueId: string, status: ChannelStatus): ChannelInfo => ({
  id, cueId, name: cueId, status, loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null,
})

export interface Fake extends StepDeps {
  list: Cue[]
  selected: string | null
  live: ChannelInfo[]
  clock: number
  accept: boolean
  played: Array<[string, boolean]>
  leveled: Array<[string, number, number, boolean]>
  notices: Array<[string, string, string | undefined]>
  done: string[]
  log: string[]
  autoFired: number
  /** O que o `autoFire` responde: `false` = a de baixo não tocou (trava). */
  autoFireOk: boolean
  view: PendingWaitView | null
  /** O que foi para o telão, na ordem. */
  shown: ScreenEntry[]
}

export function fake(): Fake {
  const f: Fake = {
    list: [],
    selected: null,
    live: [],
    clock: 1000,
    accept: true,
    played: [],
    leveled: [],
    notices: [],
    done: [],
    log: [],
    autoFired: 0,
    autoFireOk: true,
    view: null,
    shown: [],
    cues: (listId) => f.list.filter((c) => c.listId === listId),
    findCue: (id) => f.list.find((c) => c.id === id),
    selectedId: () => f.selected,
    select: (_listId, id) => {
      f.selected = id
    },
    playMusic: (cue, overlap) => {
      if (!f.accept) return null
      f.played.push([cue.id, overlap])
      f.log.push(`play ${cue.id}`)
      return `ch-${cue.id}`
    },
    liveChannels: () => f.live,
    levelChannel: (id, level, seconds, stopAtZero) => {
      f.leveled.push([id, level, seconds, stopAtZero])
      f.log.push(`level ${id}`)
    },
    notice: (level, message, refId) => {
      f.notices.push([level, message, refId])
    },
    markDone: (ids) => {
      f.done.push(...ids)
    },
    now: () => f.clock,
    autoFire: () => {
      f.autoFired++
      f.log.push('autoFire')
      return f.autoFireOk
    },
    publish: (_listId, view) => {
      f.view = view
    },
    showOnScreen: (entry) => {
      f.shown.push(entry)
    },
  }
  return f
}
