import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { smartFollowApplies, type ChecklistInput, type PadReadiness } from '../../app/checklist'
import { findProjectStepIssues } from '../../app/stepChecks'
import { followCueOf, listOf } from '../../domain/lists'
import { findMissingScreenMedia } from '../../app/screenChecks'
import { hasPlayableMedia, videoKey } from '../../audio/mediaSource'
import { isStep } from '../../domain/steps'
import type { AssetMeta, Cue, Project } from '../../domain/types'
import { isDesktopApp } from '../../app/desktopBridge'
import { AudioEngine } from '../../audio/AudioEngine'
import { playRegion, previewOptionId, previewSharesEventOutput } from '../../audio/decisions'
import { keyLabel } from '../../app/keyRules'
import { useAutoBackup } from '../../services/autoBackup'
import { wakeLock } from '../../services/wakeLock'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'

/** O que não está nos stores (áudios carregados, efeitos decodificados, bateria) é relido a cada 2 s. */
const TICK_MS = 2000
/** O espaço livre e a persistência são consultados com menos frequência. */
const STORAGE_MS = 10_000

interface BatteryLike {
  charging: boolean
  level: number
}

/** Falta o resultado da análise das batidas (nem analisada, nem pulada, nem com falha). */
const isPending = (meta: AssetMeta | undefined): boolean => meta !== undefined && !meta.rhythm

/** A lista da faixa nos avisos (só com mais de uma): o nome, o id (nomes repetidos ficam separados) e a posição da aba. */
function listFields(project: Project, cue: Cue): { list: string; listId: string; listIndex: number } {
  const list = listOf(project, cue)
  return { list: list?.name.trim() || 'Sem nome', listId: list?.id ?? cue.listId, listIndex: list ? project.lists.indexOf(list) : 0 }
}

function useTick(ms: number): void {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), ms)
    return () => window.clearInterval(id)
  }, [ms])
}

/** Bateria (`navigator.getBattery`, Chrome/Edge). `null` = o navegador não informa. */
function useBattery(): BatteryLike | null {
  const [battery, setBattery] = useState<BatteryLike | null>(null)
  useEffect(() => {
    const getBattery = (navigator as unknown as { getBattery?: () => Promise<BatteryLike> }).getBattery
    if (typeof getBattery !== 'function') return
    let alive = true
    getBattery
      .call(navigator)
      .then((manager) => {
        if (alive) setBattery(manager)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  // O BatteryManager é "vivo": lido a cada render (o relógio de 2 s re-renderiza).
  return battery ? { charging: battery.charging, level: battery.level } : null
}

interface StorageInfo {
  persisted: boolean | null
  freeBytes: number | null
}

function useStorageInfo(): { info: StorageInfo; refresh: () => void } {
  const [info, setInfo] = useState<StorageInfo>({ persisted: null, freeBytes: null })
  const [round, setRound] = useState(0)
  useEffect(() => {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
    if (!storage) return
    let alive = true
    const read = async (): Promise<void> => {
      let persisted: boolean | null = null
      let freeBytes: number | null = null
      try {
        persisted = typeof storage.persisted === 'function' ? await storage.persisted() : null
      } catch {
        persisted = null
      }
      try {
        const { usage, quota } = await storage.estimate()
        if (typeof usage === 'number' && typeof quota === 'number') freeBytes = Math.max(0, quota - usage)
      } catch {
        freeBytes = null
      }
      if (alive) setInfo({ persisted, freeBytes })
    }
    void read()
    const id = window.setInterval(() => void read(), STORAGE_MS)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [round])
  const refresh = useCallback(() => setRound((n) => n + 1), [])
  return { info, refresh }
}

/**
 * Coleta a entrada da checagem antes do evento: stores (evento, motor, cópia automática, tela) e,
 * a cada 2 s, o que só o motor sabe (áudio carregado, efeito decodificado ou com falha).
 */
export function useChecklistInput(): { input: ChecklistInput; refreshStorage: () => void } {
  useTick(TICK_MS)
  const project = useProjectStore((s) => s.project)
  const assets = useProjectStore((s) => s.assets)
  const snapshot = usePlaybackStore((s) => s.engine)
  const log = useAutoBackup((s) => s.log)
  const access = useAutoBackup((s) => s.access)
  const copying = useAutoBackup((s) => s.copying)
  const activatedStorage = useUiStore((s) => s.storage)
  const panicKey = useKeymapStore((s) => (s.map.panic ? keyLabel(s.map.panic) : null))
  const wake = useSyncExternalStore(
    (onChange) => wakeLock.subscribe(onChange),
    () => wakeLock.getStatus(),
  )
  const battery = useBattery()
  const { info: storage, refresh: refreshStorage } = useStorageInfo()

  const engine = AudioEngine.get()
  const { registry } = engine
  const padState = (assetId: string | null): PadReadiness => {
    if (!assetId || !registry.hasBlob(assetId)) return 'missing'
    if (engine.isPadReady(assetId)) return 'ready'
    return registry.hasDecodeFailed(assetId) ? 'failed' : 'loading'
  }

  const { output, preview } = snapshot
  const chosenOutput = output.devices.find((device) => device.deviceId === output.deviceId)
  const phones = preview.deviceId ? output.devices.find((device) => previewOptionId(device.deviceId) === preview.deviceId) : undefined

  const input: ChecklistInput = {
    now: Date.now(),
    audio: { ready: snapshot.ready, contextState: snapshot.contextState },
    output: {
      supported: output.supported,
      deviceId: output.deviceId,
      // Com os nomes à mostra, saída escolhida fora da lista também conta como sumida.
      missing: output.missing || (output.deviceId !== '' && output.labelsAvailable && !chosenOutput),
      label: output.deviceId && chosenOutput ? chosenOutput.label : null,
    },
    preview: {
      deviceId: preview.deviceId,
      missing: preview.route === 'unavailable',
      // Pelo aparelho de verdade: "Padrão - X" e X são o mesmo fone.
      sharesEventOutput: previewSharesEventOutput(preview.deviceId, output.activeDeviceId || output.deviceId, output.devices),
      label: phones?.label ?? null,
    },
    // Só as músicas; a "próxima" de cada uma é a da emenda: a de baixo na lista dela ou, no recomeçar, a primeira
    // música (a emenda não passa por um passo, mas a análise da próxima, sim).
    cues: (project?.cues ?? []).flatMap((cue, _index, all) => {
      if (isStep(cue)) return []
      const meta = cue.assetId ? assets[cue.assetId] : undefined
      const smartFollow = project ? smartFollowApplies(cue, project.lists) : false
      const nextAssetId = followCueOf(all, cue, project?.lists)?.assetId
      const { length } = playRegion(meta?.duration ?? 0, cue.trimIn, cue.trimOut)
      return [{
        id: cue.id,
        name: cue.name,
        hasAudio: hasPlayableMedia(cue, registry),
        ...(cue.assetId === null && cue.video ? { video: true } : {}),
        seconds: Number.isFinite(length) ? length : 0,
        measured: meta?.loudness != null,
        smartFollow,
        // O nome da lista só aparece nos avisos com mais de uma lista.
        ...(project && project.lists.length > 1 ? listFields(project, cue) : {}),
        vamp: cue.vamp,
        noAuthors: cue.assetId !== null && !cue.songAuthors.trim(),
        smartPending: smartFollow && (isPending(meta) || isPending(nextAssetId ? assets[nextAssetId] : undefined)),
      }]
    }),
    steps: project ? findProjectStepIssues(project) : [],
    screen: project ? findMissingScreenMedia(project, { hasVideo: (file) => registry.hasSource(videoKey(file)), hasPhoto: (id) => registry.hasBlob(id) }) : undefined,
    idleLoops: (project?.lists ?? []).filter((list) => list.loop && !list.sequenceFollow).map((list) => ({ id: list.id, name: list.name })),
    pads: (project?.pads ?? []).map((pad) => ({ id: pad.id, name: pad.name, state: padState(pad.assetId) })),
    levelMusic: project?.settings.levelMusic ?? true,
    storage: {
      desktop: isDesktopApp(),
      persisted: storage.persisted ?? activatedStorage?.persisted ?? null,
      freeBytes: storage.freeBytes,
    },
    backup: {
      last: project ? (log[project.id] ?? null) : null,
      updatedAt: project?.updatedAt ?? 0,
      access,
      copying,
    },
    battery,
    wake,
    masterVolume: project?.settings.masterVolume ?? 1,
    panicKey,
  }
  return { input, refreshStorage }
}
