import { AudioEngine } from '../audio/AudioEngine'
import { useUiStore } from '../store/uiStore'

/**
 * Pede confirmação antes de fechar/recarregar a aba se algo está tocando ou se o modo
 * ao vivo está ligado (F5 ou Ctrl+W acidental no meio do evento).
 */
export function installUnloadGuard(): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    const playing = AudioEngine.get().getActiveCount() > 0
    const live = useUiStore.getState().mode === 'live'
    if (!playing && !live) return
    event.preventDefault()
    // Navegadores antigos exigem returnValue para mostrar o diálogo.
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  return () => window.removeEventListener('beforeunload', onBeforeUnload)
}
