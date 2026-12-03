import { AudioEngine } from '../audio/AudioEngine'
import { isPreviewId } from '../audio/decisions'
import type { Cue, Pad, ProjectSettings } from '../domain/types'
import { usePlaybackStore } from './playbackStore'
import { useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'

/**
 * Liga o motor aos stores (o motor nunca importa stores):
 * - snapshots do motor → playbackStore (e marca cues "já tocadas"; prévias não contam);
 * - avisos do motor → toasts;
 * - settings do projeto aberto → motor;
 * - pad trocado ou esvaziado → motor solta o AudioBuffer que saiu de uso;
 * - cue excluída → sai a marca de "já tocada" dela.
 */
export function connectEngineToStores(): () => void {
  const engine = AudioEngine.get()

  let knownChannels = new Set<string>()
  let lastNoticeId = 0
  const offEngine = engine.subscribe((snapshot) => {
    const current = new Set<string>()
    const started: string[] = []
    for (const ch of snapshot.channels) {
      current.add(ch.id)
      if (!knownChannels.has(ch.id) && !isPreviewId(ch.cueId)) started.push(ch.cueId)
    }
    knownChannels = current
    usePlaybackStore.getState().applySnapshot(snapshot, started)

    const notice = snapshot.lastNotice
    if (notice && notice.id !== lastNoticeId) {
      lastNoticeId = notice.id
      useUiStore.getState().pushToast(notice.level, notice.message)
    }
  })

  let lastSettings: ProjectSettings | null = null
  const syncSettings = (settings: ProjectSettings | undefined): void => {
    if (!settings || settings === lastSettings) return
    lastSettings = settings
    engine.applySettings(settings)
  }
  let lastPads: readonly Pad[] | null = null
  let padAudio = new Set<string>()
  const syncPadAudio = (pads: readonly Pad[] = []): void => {
    if (pads === lastPads) return
    lastPads = pads
    const next = new Set<string>()
    for (const pad of pads) if (pad.assetId) next.add(pad.assetId)
    for (const id of padAudio) if (!next.has(id)) engine.releasePadAudio(id)
    padAudio = next
  }

  let lastCues: readonly Cue[] | null = null
  const syncPlayed = (cues: readonly Cue[] = []): void => {
    if (cues === lastCues) return
    lastCues = cues
    usePlaybackStore.getState().retainPlayed(new Set(cues.map((c) => c.id)))
  }

  const syncProject = (): void => {
    const project = useProjectStore.getState().project
    syncSettings(project?.settings)
    syncPadAudio(project?.pads)
    syncPlayed(project?.cues)
  }
  syncProject()
  const offProject = useProjectStore.subscribe(syncProject)

  return () => {
    offEngine()
    offProject()
  }
}
