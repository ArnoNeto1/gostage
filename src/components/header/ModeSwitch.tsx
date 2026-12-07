import { Lock, LockOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useUiStore } from '../../store/uiStore'

const UNLOCK_HOLD_MS = 1000

/**
 * Modo edição ↔ ao vivo. Travar é um clique; destravar exige segurar 1 s,
 * para ninguém sair do ao vivo sem querer no meio do evento.
 */
export function ModeSwitch() {
  const live = useUiStore((s) => s.mode === 'live')
  const setMode = useUiStore((s) => s.setMode)
  const [holding, setHolding] = useState(false)
  const timer = useRef<number | null>(null)

  const cancelHold = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    setHolding(false)
  }

  const startHold = (): void => {
    if (!live) return
    cancelHold()
    setHolding(true)
    timer.current = window.setTimeout(() => {
      timer.current = null
      setHolding(false)
      setMode('edit')
    }, UNLOCK_HOLD_MS)
  }

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  return (
    <div role="group" aria-label="Modo de operação" className="flex h-14 overflow-hidden rounded-lg border border-line-strong">
      <button
        type="button"
        aria-pressed={!live}
        title={live ? 'Segure por 1 segundo para voltar a editar' : 'Modo edição ativo'}
        onPointerDown={startHold}
        onPointerUp={cancelHold}
        onPointerLeave={cancelHold}
        onPointerCancel={cancelHold}
        className={`relative flex items-center px-4 font-display text-[1rem] font-semibold tracking-wide transition-colors ${
          live ? 'text-dim hover:text-ink' : 'bg-panel-2 text-ink'
        }`}
      >
        {live && (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 bg-select/30"
            style={{
              width: holding ? '100%' : '0%',
              transition: holding ? `width ${UNLOCK_HOLD_MS}ms linear` : 'none',
            }}
          />
        )}
        <span className="relative flex items-center gap-2">
          <LockOpen size={17} aria-hidden />
          {live ? 'Segure para editar' : 'EDIÇÃO'}
        </span>
      </button>
      <button
        type="button"
        aria-pressed={live}
        title="Ao vivo: o roteiro fica travado (nada é excluído, movido ou editado)"
        onClick={() => setMode('live')}
        className={`flex items-center gap-2 px-4 font-display text-[1rem] font-semibold tracking-wide transition-colors ${
          live ? 'bg-ink text-base' : 'text-dim hover:text-ink'
        }`}
      >
        <Lock size={17} aria-hidden />
        AO VIVO
      </button>
    </div>
  )
}
