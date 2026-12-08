import { AudioEngine } from '../audio/AudioEngine'
import { isSoundLive } from '../audio/liveSound'
import { isSeparating } from '../services/stemSeparation'

/**
 * Pede confirmação antes de fechar/recarregar a aba se algo está tocando (microfone aberto
 * incluído) ou se há separação de voz em andamento (F5 ou Ctrl+W acidental no meio do evento).
 */
export function installUnloadGuard(): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!isSoundLive(AudioEngine.get()) && !isSeparating()) return
    event.preventDefault()
    // Navegadores antigos exigem returnValue para mostrar o diálogo.
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  return () => window.removeEventListener('beforeunload', onBeforeUnload)
}
