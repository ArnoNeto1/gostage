import { Mic, OctagonX, TrendingDown, TrendingUp } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { duckPress, duckRelease, duckToggle, fadeAll, lowerOrRaiseAll, panic } from '../../app/controller'
import { keyLabel, type KeyBinding } from '../../app/keyRules'
import { lowerModeHint, topLowerButton } from '../../app/lowerText'
import { duckCaption } from '../../app/voiceText'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'

/** A tecla atual do botão; sem tecla, nada. */
function Kbd({ binding }: { binding: KeyBinding | null }) {
  if (!binding) return null
  return (
    <kbd className="rounded border border-current/30 px-1.5 py-px font-mono text-[11px] font-medium opacity-80">
      {keyLabel(binding)}
    </kbd>
  )
}

const baseButton =
  'flex h-14 items-center gap-3 rounded-lg border px-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-35'

/**
 * Explicação embaixo do nome: só aparece a partir de 2240 px. Com ela, a fileira (modo, TOCAR, Tocar juntas, os 4
 * botões de emergência, Checar antes do evento e atalhos) só cabe inteira em tela bem larga (medido no app: quebra
 * em 2100 px); abaixo disso fica só a tecla.
 */
function Hint({ children }: { children: ReactNode }) {
  return <span className="hidden min-[2240px]:inline">{children}</span>
}

/**
 * Legenda da voz por cima da linha da tecla, fora do fluxo: não alarga o botão (a largura é a de "MICROFONE";
 * a legenda, um pouco maior, ocupa o respiro da direita). Assim a fileira do cabeçalho não pula na hora da voz.
 */
function VoiceCaption({ text }: { text: string }) {
  return <span className="absolute inset-y-0 left-0 flex items-center text-[11px] font-semibold whitespace-nowrap">{text}</span>
}

/** MICROFONE, ABAIXAR TUDO (vira SUBIR TUDO), ABAIXAR E PARAR TUDO e PARAR TUDO — os botões de emergência do operador. */
export function TransportControls() {
  const ready = usePlaybackStore((s) => s.engine.ready)
  const ducked = usePlaybackStore((s) => s.engine.duckActive)
  const auto = usePlaybackStore((s) => s.engine.duckAuto)
  const held = usePlaybackStore((s) => s.engine.duckHeld)
  const caption = duckCaption(auto, held)
  const channels = usePlaybackStore((s) => s.engine.channels)
  const lower = topLowerButton(channels)
  const raising = lower.action === 'raise'
  const duckMode = useProjectStore((s) => s.project?.settings.duckMode ?? 'toggle')
  const duckLevel = useProjectStore((s) => s.project?.settings.duckLevel ?? 0.18)
  const lowerMode = useProjectStore((s) => s.project?.settings.lowerMode ?? 'fundo')
  const fadeSeconds = useProjectStore((s) => s.project?.settings.fadeAllDuration ?? 3)
  const keys = useKeymapStore((s) => s.map)
  const pointerHeld = useRef(false)
  const push = duckMode === 'push'

  // Push-to-duck pelo mouse: só solta o que o próprio mouse segurou (não derruba a tecla do Microfone segurada no teclado).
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
          {/* Com a legenda da voz, a dica e a tecla somem mas guardam o lugar (altura e largura não mudam). */}
          <span className="relative flex min-h-4 items-center text-xs whitespace-nowrap">
            <span className={`flex items-center gap-1.5 ${caption ? 'invisible' : ''}`}>
              <Hint>
                {push ? 'Segure para abaixar a' : ducked ? 'Trilhas em' : 'Abaixa as trilhas para'} {Math.round(duckLevel * 100)}%
              </Hint>
              <Kbd binding={keys.duck} />
            </span>
            {caption && <VoiceCaption text={caption} />}
          </span>
        </span>
      </button>

      <button
        type="button"
        disabled={!ready}
        onClick={lowerOrRaiseAll}
        className={`${baseButton} border-warn/45 bg-panel-2 text-ink hover:border-warn hover:text-warn`}
      >
        {raising ? (
          <TrendingUp size={22} aria-hidden className="text-warn" />
        ) : (
          <TrendingDown size={22} aria-hidden className="text-warn" />
        )}
        <span className="flex flex-col leading-tight">
          <span className="font-display text-lg font-bold tracking-wide uppercase">{lower.label}</span>
          <span className="flex items-center gap-1.5 text-xs text-dim">
            <Hint>
              {raising ? (
                `${lower.raisable} ${lower.raisable === 1 ? 'faixa volta' : 'faixas voltam'} ao normal`
              ) : (
                <>
                  {lowerModeHint(lowerMode)}
                  {/* As entradas não abaixam. O tempo aparece junto com a dica (dentro dela, some junto). */}
                  <span> em {fadeSeconds.toLocaleString('pt-BR')} s</span>
                </>
              )}
            </Hint>
            <Kbd binding={keys.lowerRaiseAll} />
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
          <span className="font-display text-lg font-bold tracking-wide">ABAIXAR E PARAR TUDO</span>
          <span className="flex items-center gap-1.5 text-xs text-dim">
            <Hint>Músicas e efeitos somem e param</Hint>
            <Kbd binding={keys.lowerStopAll} />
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
            <Kbd binding={keys.panic} />
          </span>
        </span>
      </button>
    </div>
  )
}
