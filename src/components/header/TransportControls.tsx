import { Mic, OctagonX, TrendingDown } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { duckPress, duckRelease, duckToggle, fadeAll, panic } from '../../app/controller'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-current/30 px-1.5 py-px font-mono text-[11px] font-medium opacity-80">
      {children}
    </kbd>
  )
}

const baseButton =
  'flex h-14 items-center gap-3 rounded-lg border px-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-35'

/** Explicação embaixo do nome: some abaixo de 1366 px (fica só a tecla), para a linha caber em 1280 px. */
function Hint({ children }: { children: ReactNode }) {
  return <span className="hidden min-[1366px]:inline">{children}</span>
}

/** MICROFONE, ABAIXAR TUDO e PARAR TUDO — os três botões de emergência do operador. */
export function TransportControls() {
  const ready = usePlaybackStore((s) => s.engine.ready)
  const ducked = usePlaybackStore((s) => s.engine.duckActive)
  const duckMode = useProjectStore((s) => s.project?.settings.duckMode ?? 'toggle')
  const duckLevel = useProjectStore((s) => s.project?.settings.duckLevel ?? 0.18)
  const fadeSeconds = useProjectStore((s) => s.project?.settings.fadeAllDuration ?? 3)
  const pointerHeld = useRef(false)
  const push = duckMode === 'push'

  // Push-to-duck pelo mouse: só solta o que o próprio mouse segurou (não derruba um "D" segurado no teclado).
  const pushStart = (): void => {
    pointerHeld.current = true
    duckPress()
  }
  const pushEnd = (): void => {
    if (!pointerHeld.current) return
    pointerHeld.current = false
    duckRelease()
  }

  return (
    <div className="flex items-stretch gap-2">
      <button
        type="button"
        disabled={!ready}
        aria-pressed={ducked}
        onClick={push ? undefined : duckToggle}
        onPointerDown={push ? pushStart : undefined}
        onPointerUp={push ? pushEnd : undefined}
        onPointerLeave={push ? pushEnd : undefined}
        onPointerCancel={push ? pushEnd : undefined}
        className={`${baseButton} ${
          ducked ? 'border-warn bg-warn text-base' : 'border-warn/45 bg-warn/10 text-warn hover:bg-warn/20'
        }`}
      >
        <Mic size={22} aria-hidden />
        <span className="flex flex-col leading-tight">
          <span className="font-display text-lg font-bold tracking-wide">MICROFONE</span>
          <span className="flex items-center gap-1.5 text-xs">
            <Hint>
              {push ? 'Segure para abaixar a' : ducked ? 'Trilhas em' : 'Abaixa as trilhas para'} {Math.round(duckLevel * 100)}%
            </Hint>
            <Kbd>D</Kbd>
          </span>
        </span>
      </button>

      <button
        type="button"
        disabled={!ready}
        onClick={fadeAll}
        className={`${baseButton} border-warn/45 bg-panel-2 text-ink hover:border-warn hover:text-warn`}
      >
        <TrendingDown size={22} aria-hidden className="text-warn" />
        <span className="flex flex-col leading-tight">
          <span className="font-display text-lg font-bold tracking-wide">ABAIXAR TUDO</span>
          <span className="flex items-center gap-1.5 text-xs text-dim">
            <Hint>
              Músicas e efeitos
              {/* As entradas não abaixam. O tempo só aparece em tela larga: em 1366 px a fileira não tem folga. */}
              <span className="hidden 2xl:inline"> somem em {fadeSeconds.toLocaleString('pt-BR')} s</span>
            </Hint>
            <Kbd>F</Kbd>
          </span>
        </span>
      </button>

      <button
        type="button"
        disabled={!ready}
        onClick={panic}
        className={`${baseButton} border-stop bg-stop/90 text-white hover:bg-stop`}
      >
        <OctagonX size={22} aria-hidden />
        <span className="flex flex-col leading-tight">
          <span className="font-display text-lg font-bold tracking-wide">PARAR TUDO</span>
          <span className="flex items-center gap-1.5 text-xs text-white/85">
            <Hint>Para músicas e efeitos agora</Hint>
            <Kbd>Shift + Esc</Kbd>
          </span>
        </span>
      </button>
    </div>
  )
}
