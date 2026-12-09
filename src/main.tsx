import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import * as controller from './app/controller'
import { installDesktopBridge, isDesktopApp } from './app/desktopBridge'
import { installMidiBridge } from './app/midiBridge'
import { installRemoteBridge } from './app/remoteBridge'
import { installProjector } from './projector/installProjector'
import { startMediaCleanup } from './projector/installMediaCleanup'
import { restoreThenCleanMedia } from './projector/mediaCleanup'
import { installScreenBridge } from './projector/screenBridge'
import { installDropGuard } from './app/dropGuard'
import { captureActive, hotkeyContext, installHotkeys } from './app/hotkeys'
import { startSmartFollowSync } from './app/smartFollowSync'
import { startVoiceDuck } from './app/voiceDuck'
import { installUnloadGuard } from './app/unloadGuard'
import { AudioEngine } from './audio/AudioEngine'
import { startAutosave } from './persistence/autosave'
import { startAutoBackup } from './services/autoBackup'
import { startLoudnessQueue } from './services/loudnessQueue'
import { restoreLastSession } from './services/projectService'
import { startRhythmQueue } from './services/rhythmQueue'
import { isSeparationDecisionOpen } from './services/stemSeparation'
import { loadMachinePreferences } from './services/session'
import { connectPlayLog } from './app/playLog'
import { connectEngineToStores } from './store/engineBridge'
import { useKeymapStore } from './store/keymapStore'
import { usePlaybackStore } from './store/playbackStore'
import { useProjectStore } from './store/projectStore'
import { useUiStore } from './store/uiStore'

// Inicialização fora do React (roda uma vez, imune ao duplo-efeito do StrictMode).
connectEngineToStores()
// O registro do que tocou (relatório do ECAD): só observa o motor, nunca o atrapalha.
connectPlayLog()
startAutosave()
controller.startSelectionSync()
controller.startAutoFollow()
// A Esperar: fim de disparo do motor, troca de seleção e de evento.
controller.startSteps()
startSmartFollowSync()
// Mede o volume das faixas em segundo plano (só com tudo em silêncio).
startLoudnessQueue()
// Analisa as batidas para a troca inteligente, depois da medição (só no app de Windows, no modo
// edição, com tudo em silêncio).
startRhythmQueue()
// Cópia de segurança automática na pasta escolhida (só com tudo em silêncio).
startAutoBackup()
// Escuta as entradas ao vivo e abaixa a música quando alguém fala (só as entradas com a chave ligada).
startVoiceDuck()
installUnloadGuard()
installDropGuard()
installDesktopBridge()
installRemoteBridge()
installMidiBridge()
// Telão: monitores do app de Windows; reabre o telão se estava aberto.
installScreenBridge()
// Telão: o que aparece nele (vídeos, imagens presas, fotos e sequências) e a prévia. Só no app de Windows.
if (isDesktopApp()) installProjector()
installHotkeys(
  controller.dispatchKeyAction,
  () => {
    const ui = useUiStore.getState()
    const keys = useKeymapStore.getState()
    return {
      ...hotkeyContext(
        { ...ui, separationDialog: isSeparationDecisionOpen() },
        useProjectStore.getState().project?.settings.duckMode ?? 'toggle',
      ),
      keymap: keys.map,
      capturing: captureActive(keys.capturing, ui.dialog),
    }
  },
  (key) => useKeymapStore.getState().captureKey(key),
  () => useKeymapStore.getState().cancelCapture(),
)
loadMachinePreferences().catch(() => undefined)
// Terminou de abrir: limpa a pasta de vídeos do telão (só no app de Windows). Falha da limpeza só vai ao console.
void restoreThenCleanMedia(restoreLastSession, startMediaCleanup, (reason) =>
  useProjectStore.getState().failLoading(`Não foi possível abrir o banco local: ${reason}`),
)

// App instalável: o service worker guarda o app para abrir sem internet. Só no build final
// (no desenvolvimento ele atrapalharia o recarregamento automático) e fora do app de Windows,
// onde os arquivos já são locais.
if (import.meta.env.PROD && import.meta.env.MODE !== 'desktop' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err: unknown) => {
      console.warn('[GoStage] o app não ficou disponível offline', err)
    })
  })
}

if (import.meta.env.DEV) {
  // Atalho de depuração no console do navegador (só em desenvolvimento).
  ;(window as unknown as { __gostage?: unknown }).__gostage = {
    engine: AudioEngine.get(),
    project: useProjectStore,
    playback: usePlaybackStore,
    ui: useUiStore,
    controller,
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
