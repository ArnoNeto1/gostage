import { AudioEngine } from '../audio/AudioEngine'
import { isSoundLive } from '../audio/liveSound'
import { isSeparating } from '../services/stemSeparation'
import { useUiStore } from '../store/uiStore'

/**
 * Pede confirmação antes de fechar/recarregar a aba se algo está tocando (microfone aberto
 * incluído), se o modo ao vivo está ligado ou se há separação de voz em andamento (F5 ou Ctrl+W
 * acidental no meio do evento).
 */
export function installUnloadGuard(): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    const playing = isSoundLive(AudioEngine.get())
    const live = useUiStore.getState().mode === 'live'
    if (!playing && !live && !isSeparating()) return
    event.preventDefault()
    // Navegadores antigos exigem returnValue para mostrar o diálogo.
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  return () => window.removeEventListener('beforeunload', onBeforeUnload)
}
