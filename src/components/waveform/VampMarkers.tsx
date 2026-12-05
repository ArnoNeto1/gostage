import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clockText, gripAreas, keyMove, spokenTime, timeToX, xToTime } from './geometry'
import { dragVampMarker, nudgeVampMarker, vampMarkerLimits, type Span, type VampMarker, type VampSection } from './vampSection'

interface VampMarkersProps {
  /** Linha do tempo (s): o arquivo inteiro. */
  duration: number
  /** Largura da forma de onda (px). */
  width: number
  /** Região tocada agora (com o arrasto das alças do corte): o trecho aparece preso a ela. */
  region: Span
  section: VampSection
  /** Tempos fortes analisados (s, no arquivo); `null` = sem análise (o marcador fica livre). */
  downbeats: ArrayLike<number> | null
  /** Valor final de um marcador: uma gravação só, ou seja, um passo de Desfazer. */
  onCommit(patch: Partial<VampSection>): void
}

// "Começo/Fim do trecho" já nomeiam o corte da faixa: os marcadores da repetição têm nome próprio.
const LABEL: Record<VampMarker, string> = { start: 'Início da repetição', end: 'Fim da repetição' }
const round1 = (value: number): number => Math.round(value * 10) / 10
const within = (value: number, { start, end }: Span): number => Math.min(end, Math.max(start, value))

/**
 * Repetir trecho por cima da forma de onda: a área do trecho destacada e os marcadores Início e Fim, em violeta
 * (as alças do corte são brancas). Arrastar gruda nos tempos fortes analisados; as setas movem 0,1 s (com Shift,
 * 1 s). A área de pegar é a metade de baixo: em cima de uma alça do corte, a metade de cima continua pegando a
 * alça. Arrastar só mexe no estado local e grava ao soltar.
 */
export function VampMarkers({ duration, width, region, section, downbeats, onCommit }: VampMarkersProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ marker: VampMarker; grab: number; value: number; moved: boolean } | null>(null)
  const [draft, setDraft] = useState<VampSection | null>(null)
  const [dragging, setDragging] = useState<VampMarker | null>(null)
  const [focused, setFocused] = useState<VampMarker | null>(null)
  const current = draft ?? section
  const shown: VampSection = { vampStart: within(current.vampStart, region), vampEnd: within(current.vampEnd, region) }
  const valueOf = (marker: VampMarker): number => (marker === 'start' ? shown.vampStart : shown.vampEnd)
  const patchOf = (marker: VampMarker, value: number): Partial<VampSection> =>
    marker === 'start' ? { vampStart: value } : { vampEnd: value }
  const xs = timeToX(shown.vampStart, duration, width)
  const xe = timeToX(shown.vampEnd, duration, width)
  const areas = gripAreas(xs, xe)

  /** Solta o marcador: grava uma vez só (se ele mudou), ou desiste (Esc, toque cancelado). */
  const finish = (commit: boolean): void => {
    const active = drag.current
    if (!active) return
    drag.current = null
    setDragging(null)
    setDraft(null)
    if (commit && active.moved) onCommit(patchOf(active.marker, active.value))
  }

  const pointerDown = (marker: VampMarker) => (event: PointerEvent<HTMLDivElement>): void => {
    const box = boxRef.current?.getBoundingClientRect()
    if (event.button !== 0 || !box) return
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
    // Pega o marcador de onde o dedo/mouse está: ele não "pula" para o ponteiro.
    const grab = event.clientX - box.left - timeToX(valueOf(marker), duration, box.width)
    drag.current = { marker, grab, value: valueOf(marker), moved: false }
    setDragging(marker)
  }

  const pointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const active = drag.current
    const box = boxRef.current?.getBoundingClientRect()
    if (!active || !box) return
    const seconds = xToTime(event.clientX - box.left - active.grab, duration, box.width)
    const value = dragVampMarker(active.marker, seconds, shown, region, downbeats)
    if (value === active.value) return
    active.value = value
    active.moved = true
    setDraft({ ...shown, ...patchOf(active.marker, value) })
  }

  const keyDown = (marker: VampMarker) => (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !event.shiftKey && drag.current) {
      // Esc no meio do arrasto: o marcador volta e nada é gravado (o editor continua aberto).
      event.preventDefault()
      event.stopPropagation()
      finish(false)
      return
    }
    const move = keyMove(event.key, event.shiftKey)
    if (move === null || drag.current || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    setFocused(marker)
    onCommit(patchOf(marker, nudgeVampMarker(marker, move, shown, region)))
  }

  const renderMarker = (marker: VampMarker) => {
    const area = marker === 'start' ? areas.left : areas.right
    const line = area.line - area.left
    const value = valueOf(marker)
    const limits = vampMarkerLimits(marker, shown, region)
    return (
      <div
        key={marker}
        role="slider"
        tabIndex={0}
        aria-label={LABEL[marker]}
        aria-orientation="horizontal"
        aria-valuemin={round1(limits.min)}
        aria-valuemax={round1(Number.isFinite(limits.max) ? limits.max : duration)}
        aria-valuenow={round1(value)}
        aria-valuetext={spokenTime(value)}
        onPointerDown={pointerDown(marker)}
        onPointerMove={pointerMove}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onLostPointerCapture={() => finish(false)}
        onKeyDown={keyDown(marker)}
        onFocus={(event) => setFocused(event.currentTarget.matches(':focus-visible') ? marker : null)}
        onBlur={() => setFocused(null)}
        className="pointer-events-auto absolute bottom-0 z-30 h-1/2 cursor-ew-resize rounded-sm"
        style={{ left: area.left, width: area.width }}
      >
        {/* Bandeira embaixo, voltada para dentro do trecho. */}
        <span
          aria-hidden
          className={`absolute bottom-0 h-4 w-2.5 bg-vamp ${marker === 'start' ? 'rounded-r-sm' : 'rounded-l-sm'}`}
          style={{ left: marker === 'start' ? line : line - 10 }}
        />
      </div>
    )
  }

  const shownMarker = dragging ?? focused
  const tipX = shownMarker === 'start' ? xs : xe

  return (
    <div ref={boxRef} className="pointer-events-none absolute inset-0">
      <div aria-hidden className="absolute inset-y-0 bg-vamp/15" style={{ left: xs, width: Math.max(1, xe - xs) }} />
      <div aria-hidden className="absolute bottom-0 h-1 bg-vamp/70" style={{ left: xs, width: Math.max(1, xe - xs) }} />
      <span aria-hidden className={`absolute inset-y-0 bg-vamp ${dragging === 'start' ? 'w-[3px]' : 'w-0.5'}`} style={{ left: xs - 1 }} />
      <span aria-hidden className={`absolute inset-y-0 bg-vamp ${dragging === 'end' ? 'w-[3px]' : 'w-0.5'}`} style={{ left: xe - 1 }} />
      {renderMarker('start')}
      {renderMarker('end')}
      {shownMarker && (
        <span
          aria-hidden
          className="absolute bottom-5 z-30 -translate-x-1/2 rounded bg-vamp px-1.5 py-0.5 font-mono text-xs font-semibold whitespace-nowrap tabular-nums text-base shadow-md shadow-black/40"
          style={{ left: Math.min(width - 34, Math.max(34, tipX)) }}
        >
          {clockText(valueOf(shownMarker))}
        </span>
      )}
    </div>
  )
}
