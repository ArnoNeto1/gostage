import { AudioEngine } from '../audio/AudioEngine'
import { isPreviewId } from '../audio/decisions'
import type { ChannelInfo } from '../audio/types'
import type { Pad } from '../domain/types'
import { newId } from '../lib/ids'
import { appendEntry, updateEntry } from '../services/playLogStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'

// O registro do que tocou em cada evento, para o relatório do ECAD. Cada execução real entra uma vez, na
// ordem em que aconteceu. O motor não sabe disto: aqui só se observam as fotos dele (que chegam quando um
// canal muda de estado, nunca por quadro), e um temporizador cuida do instante em que a execução passa a valer.

/** Uma execução registrada. Título e autores são a foto do momento em que a linha nasceu. */
export interface PlayLogEntry {
  id: string
  /** Quando a faixa começou a tocar (ISO). */
  at: string
  kind: 'cue' | 'pad'
  /** Id da faixa ou do efeito. */
  refId: string
  title: string
  authors: string
  /** Tempo tocado, em ms (pausa não conta). Efeito: 0. */
  playedMs: number
  /** Estava no modo Ao vivo quando a linha nasceu. */
  live: boolean
  /** O áudio da faixa ou do efeito quando a linha nasceu; ausente nas linhas antigas. */
  assetId?: string | null
  /** Escolha do operador no relatório: `true` = fora, `false` = dentro; ausente = ainda sem escolha. */
  excluded?: boolean
}

/** Tocar este tanto (ou a faixa inteira, se for mais curta) faz a execução valer. */
export const COUNT_AFTER_MS = 10_000
/** Faixa curta tocada até o fim vale: o limite é o tamanho do trecho menos isto. */
const SHORT_MARGIN_S = 0.5

const COUNTING = new Set<string>(['playing', 'fading', 'stopping'])

export interface CueDescription {
  title: string
  authors: string
  /** O áudio da faixa agora; ausente = desconhecido. */
  assetId?: string | null
  /** Tamanho do trecho que toca, em segundos; `null` = desconhecido. */
  regionSec: number | null
}

export interface PlayLogDeps {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  projectId(): string | null
  isLive(): boolean
  describeCue(cueId: string): CueDescription | null
  sink: {
    append(projectId: string, entry: PlayLogEntry): void
    update(projectId: string, id: string, playedMs: number): void
  }
}

type ObservedChannel = Pick<ChannelInfo, 'id' | 'cueId' | 'name' | 'status'>

export interface PlayLogger {
  observe(snapshot: { channels: readonly ObservedChannel[] }): void
  padPlayed(pad: Pick<Pad, 'id' | 'name' | 'assetId' | 'songTitle' | 'songAuthors' | 'ecad'>): void
  dispose(): void
}

interface Tracked {
  cueId: string
  name: string
  projectId: string | null
  thresholdMs: number
  /** Tempo contado até a última mudança de estado (ms). */
  playedMs: number
  /** Desde quando está contando (ms do relógio); `null` = parado, pausado ou carregando. */
  since: number | null
  /** Quando começou a contar pela primeira vez (ms do relógio). */
  startedAt: number | null
  entryId: string | null
  timer: unknown
}

export const thresholdMsFor = (regionSec: number | null): number =>
  regionSec === null ? COUNT_AFTER_MS : Math.min(COUNT_AFTER_MS, (Math.max(SHORT_MARGIN_S, regionSec) - SHORT_MARGIN_S) * 1000)

export function createPlayLogger(deps: PlayLogDeps): PlayLogger {
  const tracked = new Map<string, Tracked>()

  // O relógio pode voltar no meio da música: o que se soma nunca é negativo.
  const sinceMs = (t: Tracked): number => (t.since === null ? 0 : Math.max(0, deps.now() - t.since))
  const playedNow = (t: Tracked): number => t.playedMs + sinceMs(t)

  const createEntry = (t: Tracked): void => {
    if (t.entryId !== null || t.projectId === null || t.startedAt === null) return
    const info = deps.describeCue(t.cueId)
    const entry: PlayLogEntry = {
      id: newId(),
      at: new Date(t.startedAt).toISOString(),
      kind: 'cue',
      refId: t.cueId,
      title: info?.title.trim() || t.name,
      authors: info?.authors.trim() ?? '',
      playedMs: Math.round(playedNow(t)),
      live: deps.isLive(),
      assetId: info?.assetId ?? null,
    }
    t.entryId = entry.id
    deps.sink.append(t.projectId, entry)
  }

  const startCounting = (t: Tracked): void => {
    if (t.since !== null) return
    t.since = deps.now()
    t.startedAt ??= t.since
    if (t.entryId === null) {
      t.timer = deps.setTimer(() => {
        t.timer = undefined
        try {
          createEntry(t)
        } catch (err) {
          console.warn('[GoStage] falha ao registrar o que tocou', err) // o registro nunca derruba o som
        }
      }, Math.max(0, t.thresholdMs - t.playedMs))
    }
  }

  const stopCounting = (t: Tracked): void => {
    if (t.timer !== undefined) deps.clearTimer(t.timer)
    t.timer = undefined
    t.playedMs += sinceMs(t)
    t.since = null
  }

  const finish = (t: Tracked): void => {
    stopCounting(t)
    if (t.entryId === null && t.playedMs >= t.thresholdMs && t.startedAt !== null) createEntry(t)
    else if (t.entryId !== null && t.projectId !== null) deps.sink.update(t.projectId, t.entryId, Math.round(t.playedMs))
  }

  return {
    observe(snapshot) {
      const present = new Set<string>()
      for (const ch of snapshot.channels) {
        if (isPreviewId(ch.cueId)) continue
        present.add(ch.id)
        let t = tracked.get(ch.id)
        if (!t) {
          t = {
            cueId: ch.cueId,
            name: ch.name,
            projectId: deps.projectId(),
            thresholdMs: thresholdMsFor(deps.describeCue(ch.cueId)?.regionSec ?? null),
            playedMs: 0,
            since: null,
            startedAt: null,
            entryId: null,
            timer: undefined,
          }
          tracked.set(ch.id, t)
        }
        t.name = ch.name
        if (COUNTING.has(ch.status)) startCounting(t)
        else stopCounting(t)
      }
      for (const [id, t] of tracked) {
        if (present.has(id)) continue
        tracked.delete(id)
        finish(t)
      }
    },
    padPlayed(pad) {
      const projectId = deps.projectId()
      if (!pad.ecad || projectId === null) return
      deps.sink.append(projectId, {
        id: newId(),
        at: new Date(deps.now()).toISOString(),
        kind: 'pad',
        refId: pad.id,
        title: pad.songTitle.trim() || pad.name,
        authors: pad.songAuthors.trim(),
        playedMs: 0,
        live: deps.isLive(),
        assetId: pad.assetId,
      })
    },
    dispose() {
      for (const t of tracked.values()) if (t.timer !== undefined) deps.clearTimer(t.timer)
      tracked.clear()
    },
  }
}

let active: PlayLogger | null = null

/** Liga o registro ao motor e aos stores (junto do `connectEngineToStores`). Devolve o desligar. */
export function connectPlayLog(): () => void {
  const logger = createPlayLogger({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    projectId: () => useProjectStore.getState().project?.id ?? null,
    isLive: () => useUiStore.getState().mode === 'live',
    describeCue: (cueId) => {
      const { project, assets } = useProjectStore.getState()
      const cue = project?.cues.find((c) => c.id === cueId)
      if (!cue) return null
      const duration = cue.assetId ? (assets[cue.assetId]?.duration ?? 0) : 0
      const end = cue.trimOut ?? (duration > 0 ? duration : null)
      return { title: cue.songTitle, authors: cue.songAuthors, assetId: cue.assetId, regionSec: end === null ? null : end - cue.trimIn }
    },
    sink: { append: appendEntry, update: updateEntry },
  })
  active = logger
  const off = AudioEngine.get().subscribe((snapshot) => {
    try {
      logger.observe(snapshot)
    } catch (err) {
      console.warn('[GoStage] falha ao observar o que tocou', err) // o registro nunca derruba o som
    }
  })
  return () => {
    off()
    logger.dispose()
    if (active === logger) active = null
  }
}

/** Um disparo de efeito que o motor aceitou: vira uma linha na hora, se o efeito entra no relatório. */
export function recordPadPlay(pad: Pad): void {
  try {
    active?.padPlayed(pad)
  } catch (err) {
    console.warn('[GoStage] falha ao registrar o efeito', err) // o registro nunca derruba o som
  }
}
