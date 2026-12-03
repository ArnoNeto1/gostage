import { AudioEngine } from '../audio/AudioEngine'
import { isPreviewId } from '../audio/decisions'
import type { Cue, EqBands, Pad, ProjectSettings } from '../domain/types'
import { sameEq } from '../domain/validation'
import { usePlaybackStore } from './playbackStore'
import { useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'

/**
 * Liga o motor aos stores (o motor nunca importa stores):
 * - snapshots do motor → playbackStore (e marca cues "já tocadas"; prévias não contam);
 * - avisos do motor → toasts;
 * - settings do projeto aberto → motor;
 * - pad trocado ou esvaziado → motor solta o AudioBuffer que saiu de uso;
 * - pad que some (esvaziado, ou por Desfazer/Refazer) → as vozes dele param;
 * - áudio de pad que reaparece (Desfazer "Esvaziar efeito") → motor prepara de novo;
 * - volume salvo de pad que muda (editor, Desfazer/Refazer) → as vozes tocando seguem o novo;
 * - equalizador de cue que muda (editor, Desfazer/Refazer) → os disparos e a prévia dela seguem o
 *   novo, em rampa (o do Geral vai junto com as settings);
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
  let padIds = new Set<string>()
  let padAudio = new Set<string>()
  const syncPads = (pads: readonly Pad[] = []): void => {
    if (pads === lastPads) return
    const volumeBefore = new Map((lastPads ?? []).map((pad) => [pad.id, pad.volume]))
    lastPads = pads
    const ids = new Set<string>()
    const audio = new Set<string>()
    for (const pad of pads) {
      ids.add(pad.id)
      if (pad.assetId) audio.add(pad.assetId)
      // Volume salvo que mudou (editor, Desfazer/Refazer) vale já para o que está tocando.
      const before = volumeBefore.get(pad.id)
      if (before !== undefined && before !== pad.volume) engine.setPadVolume(pad.id, pad.volume)
    }
    // Pad que saiu do evento some da mesa e do "Tocando agora": o som dele para junto, como no
    // Esvaziar efeito (senão só o Abaixar tudo ou o Parar tudo o alcançariam).
    for (const id of padIds) if (!ids.has(id)) engine.releasePad(id)
    for (const id of padAudio) if (!audio.has(id)) engine.releasePadAudio(id)
    // Áudio de pad que voltou (Desfazer "Esvaziar efeito" ou a troca de áudio) e ainda não está
    // preparado: decodifica de novo. Abrir evento e importar já preparam (aí já está marcado).
    const missing = [...audio].filter((id) => !padAudio.has(id) && !engine.registry.isPadAsset(id))
    if (missing.length > 0) engine.preparePads(missing)
    padIds = ids
    padAudio = audio
  }

  let lastCues: readonly Cue[] | null = null
  let cueEq = new Map<string, EqBands>()
  const syncCues = (cues: readonly Cue[] = []): void => {
    if (cues === lastCues) return
    lastCues = cues
    usePlaybackStore.getState().retainPlayed(new Set(cues.map((c) => c.id)))
    // Equalizador salvo que mudou vale já para o que está tocando da faixa (e para a prévia dela).
    const eqNow = new Map<string, EqBands>()
    for (const cue of cues) {
      eqNow.set(cue.id, cue.eq)
      const before = cueEq.get(cue.id)
      if (before && !sameEq(before, cue.eq)) engine.setCueEq(cue.id, cue.eq)
    }
    cueEq = eqNow
  }

  const syncProject = (): void => {
    const project = useProjectStore.getState().project
    syncSettings(project?.settings)
    syncPads(project?.pads)
    syncCues(project?.cues)
  }
  syncProject()
  const offProject = useProjectStore.subscribe(syncProject)

  return () => {
    offEngine()
    offProject()
  }
}
