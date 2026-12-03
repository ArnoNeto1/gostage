import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import * as controller from './app/controller'
import { installDesktopBridge } from './app/desktopBridge'
import { installDropGuard } from './app/dropGuard'
import { installHotkeys } from './app/hotkeys'
import { installUnloadGuard } from './app/unloadGuard'
import { AudioEngine } from './audio/AudioEngine'
import { startAutosave } from './persistence/autosave'
import { startAutoBackup } from './services/autoBackup'
import { startLoudnessQueue } from './services/loudnessQueue'
import { restoreLastSession } from './services/projectService'
import { loadMachinePreferences } from './services/session'
import { connectEngineToStores } from './store/engineBridge'
import { usePlaybackStore } from './store/playbackStore'
import { useProjectStore } from './store/projectStore'
import { useUiStore } from './store/uiStore'

// Inicialização fora do React (roda uma vez, imune ao duplo-efeito do StrictMode).
connectEngineToStores()
startAutosave()
controller.startSelectionSync()
controller.startAutoFollow()
// Mede o volume das faixas em segundo plano (só no modo edição, com tudo em silêncio).
startLoudnessQueue()
// Cópia de segurança automática na pasta escolhida (só no modo edição, com tudo em silêncio).
startAutoBackup()
installUnloadGuard()
installDropGuard()
installDesktopBridge()
installHotkeys(controller.dispatchKeyAction, () => {
  const ui = useUiStore.getState()
  const editing = ui.editingCueId !== null || ui.editingPadId !== null
  // A biblioteca de efeitos é uma janela: com ela aberta (até sobre o editor do efeito), as teclas
  // dos efeitos não disparam nada e Desfazer/Refazer esperam.
  const other = ui.dialog !== null || ui.library !== null
  return {
    modalOpen: editing || other,
    editorOpen: editing && !other,
    live: ui.mode === 'live',
    duckMode: useProjectStore.getState().project?.settings.duckMode ?? 'toggle',
    presenterRemote: ui.presenterRemote,
  }
})
loadMachinePreferences().catch(() => undefined)
restoreLastSession().catch((err: unknown) => {
  const reason = err instanceof Error ? err.message : String(err)
  useProjectStore.getState().failLoading(`Não foi possível abrir o banco local: ${reason}`)
})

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
