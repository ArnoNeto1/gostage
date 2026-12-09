import { AudioEngine } from '../audio/AudioEngine'
import { useProjectStore } from '../store/projectStore'
import { onProjectorScreenReady, useProjectorStore } from '../store/projectorStore'
import { useUiStore } from '../store/uiStore'
import { mediaUrl } from './mediaBridge'
import { createProjectorController, type LoopVideo } from './projectorController'
import { setProjectorController } from './types'

// Liga o controle do telão ao motor, aos stores e à janela do telão (só no app de Windows). Depois disto o
// `projector()` de types.ts é o de verdade: o roteiro (fotos, sequências), o Parar tudo/Pânico e o Apagar
// telão chegam nele.

/** O vídeo em loop sem som de uma imagem presa: um <video> mudo só desta página. */
function startLoop(file: string): LoopVideo | null {
  const video = document.createElement('video')
  // Antes do src: a imagem precisa poder ser capturada (pasta `midia` é outra origem, servida com CORS).
  video.crossOrigin = 'anonymous'
  video.muted = true
  video.loop = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = mediaUrl(file)
  video.play().catch(() => undefined)
  let stream: MediaStream | null = null
  return {
    stream: () => (stream ??= (video as HTMLVideoElement & { captureStream(): MediaStream }).captureStream()),
    dispose: () => {
      for (const t of stream?.getTracks() ?? []) t.stop()
      video.pause()
      video.removeAttribute('src')
      video.load()
    },
  }
}

/** Instala o controle do telão; devolve a função que o desfaz. */
export function installProjector(): () => void {
  const engine = AudioEngine.get()
  const project = () => useProjectStore.getState().project
  const ctl = createProjectorController({
    subscribeEngine: (fn) => engine.subscribe(fn),
    addEndListener: (fn) => engine.addChannelEndListener(fn),
    videoOf: (channelId) => engine.videoOf(channelId),
    fadeLeftOf: (channelId) => engine.fadeLeftOf(channelId),
    cueOf: (cueId) => project()?.cues.find((c) => c.id === cueId),
    photoUrl: (assetId) => engine.registry.acquireUrl(assetId),
    releasePhotoUrl: (assetId) => engine.registry.releaseUrl(assetId),
    fixedImageId: () => project()?.settings.screenImageId ?? null,
    screen: () => useProjectorStore.getState().api(),
    preview: (content) => useProjectorStore.setState({ preview: content }),
    publish: (entries, blank) => useProjectorStore.setState({ entries: [...entries], blank }),
    loopVideo: startLoop,
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    toastOnce: (message) => useUiStore.getState().pushToast('warning', message),
  })
  setProjectorController(ctl)
  onProjectorScreenReady(() => ctl.refresh())

  // Outro evento: o telão do anterior sai. Imagem da tela fixa trocada: aparece se nada está ativo.
  let projectId = project()?.id
  let fixedId = project()?.settings.screenImageId
  const offProject = useProjectStore.subscribe(() => {
    const p = project()
    if (p?.id !== projectId) {
      projectId = p?.id
      fixedId = p?.settings.screenImageId
      ctl.clearAll()
    } else if (p?.settings.screenImageId !== fixedId) {
      fixedId = p?.settings.screenImageId
      ctl.update()
    }
  })

  return () => {
    offProject()
    onProjectorScreenReady(null)
    setProjectorController(null)
    ctl.dispose()
  }
}
