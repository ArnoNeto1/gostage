import { useState } from 'react'
import { isDesktopApp } from '../app/desktopBridge'
import { AudioEngine } from '../audio/AudioEngine'
import { activateAudio } from '../services/session'
import { usePlaybackStore } from '../store/playbackStore'

/**
 * Tela de ativação: o navegador só libera som depois de um clique. Reaparece se o sistema
 * suspender o áudio (troca de saída, economia de energia), para o operador retomar na hora.
 */
export function ActivationOverlay() {
  const ready = usePlaybackStore((s) => s.engine.ready)
  const contextState = usePlaybackStore((s) => s.engine.contextState)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const suspended = ready && (contextState === 'suspended' || contextState === 'interrupted')
  if (ready && !suspended) return null

  const onActivate = (): void => {
    setBusy(true)
    setError(null)
    const task = suspended ? AudioEngine.get().resume() : activateAudio()
    task
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false))
  }

  return (
    <div data-top-layer className="fixed inset-0 z-50 flex items-center justify-center bg-base/90 p-6 backdrop-blur-sm">
      <div className="flex w-full max-w-md flex-col items-center text-center">
        <h2 className="font-display text-4xl font-semibold">{suspended ? 'O áudio foi pausado pelo sistema' : 'Pronto para o evento?'}</h2>
        <p className="mt-3 text-lg text-dim">
          {suspended
            ? 'Isso acontece ao trocar a saída de som ou quando o notebook economiza energia. Retome antes de tocar a próxima faixa.'
            : isDesktopApp()
              ? 'O som só é liberado depois de um clique. Ative antes de o evento começar e deixe o GoStage aberto.'
              : 'O navegador só libera o som depois de um clique. Ative antes de o evento começar e deixe esta aba aberta.'}
        </p>
        <button
          type="button"
          onClick={onActivate}
          disabled={busy}
          className="mt-8 h-20 w-full rounded-xl bg-go font-display text-3xl font-bold text-go-ink hover:brightness-110 disabled:opacity-60"
        >
          {suspended ? 'Retomar o áudio' : 'Ativar o áudio'}
        </button>
        {error && <p className="mt-4 text-stop">Não foi possível ativar: {error}</p>}
      </div>
    </div>
  )
}
