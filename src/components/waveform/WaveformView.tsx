import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { playRegion } from '../../audio/decisions'
import type { AssetWaveform } from '../../domain/types'
import { useFrame } from '../../hooks/useFrame'
import { formatDuration } from '../../lib/time'
import { columnLevels, drawWaveform, type WaveformPalette } from './draw'
import {
  clampEnd,
  clampStart,
  clockText,
  keyMove,
  maxStart,
  minEnd,
  nudgeEnd,
  nudgeStart,
  rulerStep,
  spokenTime,
  timeToX,
  xToTime,
} from './geometry'

/** Corte: Começo e Fim do trecho (`trimOut` `null` = até o fim do arquivo). */
export interface Trim {
  trimIn: number
  trimOut: number | null
}

type Handle = 'in' | 'out'

interface WaveformViewProps {
  waveform: AssetWaveform | null
  /** Linha do tempo (s): o arquivo inteiro. */
  duration: number
  trim: Trim
  /** Arrastando uma alça: o trecho provisório (só estado local, nada gravado); `null` = soltou. */
  onDraft(trim: Trim | null): void
  /** Valor final de uma alça: uma gravação só, ou seja, um passo de Desfazer. */
  onCommit(patch: Partial<Trim>): void
  /** Clique na onda: prévia a partir daquele ponto; `null` = prévia indisponível. */
  onPlayFrom: ((seconds: number) => void) | null
  /** Posição (s) do que toca agora, lida a cada quadro; `null` = parado. */
  readPosition(): number | null
  /** Aviso sobre a onda (calculando, indisponível, silêncio). */
  message: string | null
}

interface Size {
  width: number
  height: number
  dpr: number
}

/** Meia largura da área de pegar de cada alça (px). */
const GRIP = 8
const round1 = (value: number): number => Math.round(value * 10) / 10

/** Tamanho do elemento (px CSS) e a densidade de pixels da tela, que muda ao levar a janela a outro monitor. */
function useBoxSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0, dpr: 1 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let media: MediaQueryList | null = null
    const measure = (): void => {
      const dpr = window.devicePixelRatio || 1
      const { clientWidth: width, clientHeight: height } = el
      setSize((s) => (s.width === width && s.height === height && s.dpr === dpr ? s : { width, height, dpr }))
      media?.removeEventListener('change', measure)
      media = window.matchMedia(`(resolution: ${dpr}dppx)`)
      media.addEventListener('change', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => {
      observer.disconnect()
      media?.removeEventListener('change', measure)
    }
  }, [ref])
  return size
}

/** Cores da onda a partir dos tokens do tema (index.css). */
function themePalette(): WaveformPalette {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string, fallback: string): string => style.getPropertyValue(`--color-${name}`).trim() || fallback
  const select = token('select', '#3e7bfa')
  return { wave: select, dim: token('faint', '#5b6679'), region: select, grid: token('line', '#262f3f') }
}

/** Área de pegar de cada alça. Coladas, cada uma fica com o seu lado: o Começo à esquerda, o Fim à direita. */
function gripAreas(xs: number, xe: number): Record<Handle, { left: number; width: number; line: number }> {
  const split = xe - xs < 2 * GRIP ? (xs + xe) / 2 : null
  const inRight = split ?? xs + GRIP
  const outLeft = split ?? xe - GRIP
  return {
    in: { left: xs - GRIP, width: inRight - xs + GRIP, line: xs },
    out: { left: outLeft, width: xe + GRIP - outLeft, line: xe },
  }
}

/**
 * Forma de onda do arquivo inteiro com o trecho que toca: alças Começo e Fim (arrastar, setas),
 * clique para ouvir de um ponto e cursor de reprodução. O canvas só redesenha quando muda o tamanho,
 * os dados ou o trecho; o cursor é um elemento à parte, movido a cada quadro.
 */
export function WaveformView({ waveform, duration, trim, onDraft, onCommit, onPlayFrom, readPosition, message }: WaveformViewProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  const lastCursor = useRef(Number.NaN)
  const drag = useRef<{ handle: Handle; grab: number; value: number | null; moved: boolean } | null>(null)
  const [dragging, setDragging] = useState<Handle | null>(null)
  const [focused, setFocused] = useState<Handle | null>(null)
  const size = useBoxSize(boxRef)

  const region = playRegion(duration, trim.trimIn, trim.trimOut)
  const start = region.start
  const end = Number.isFinite(region.end) ? region.end : duration
  const columns = Math.round(size.width * size.dpr)
  const rows = Math.round(size.height * size.dpr)
  const gridStep = rulerStep(duration, size.width)
  const levels = useMemo(
    () => (waveform && columns > 0 ? columnLevels(waveform, duration, columns) : null),
    [waveform, duration, columns],
  )
  const interactive = duration > 0 && size.width > 0

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || columns === 0 || rows === 0) return
    if (canvas.width !== columns) canvas.width = columns
    if (canvas.height !== rows) canvas.height = rows
    drawWaveform(ctx, columns, rows, { levels, duration, start, end, gridStep }, themePalette())
  }, [levels, columns, rows, duration, start, end, gridStep])

  useFrame(() => {
    const cursor = cursorRef.current
    if (!cursor) return
    const position = readPosition()
    const x = position === null || !(duration > 0) ? -1 : timeToX(position, duration, size.width)
    if (x === lastCursor.current) return
    lastCursor.current = x
    cursor.style.opacity = x < 0 ? '0' : '1'
    if (x >= 0) cursor.style.transform = `translateX(${x - 1}px)`
  })

  const valueAt = (handle: Handle, clientX: number, grab: number): number | null => {
    const box = boxRef.current?.getBoundingClientRect()
    const t = box ? xToTime(clientX - box.left - grab, duration, box.width) : 0
    return handle === 'in' ? clampStart(t, duration, trim.trimOut) : clampEnd(t, duration, trim.trimIn)
  }

  /** Solta a alça: grava uma vez só (se ela mudou), ou desiste (Esc, toque cancelado). */
  const finish = (commit: boolean): void => {
    const current = drag.current
    if (!current) return
    drag.current = null
    setDragging(null)
    onDraft(null)
    if (commit && current.moved) onCommit(current.handle === 'in' ? { trimIn: current.value ?? 0 } : { trimOut: current.value })
  }

  const pointerDown = (handle: Handle) => (event: PointerEvent<HTMLDivElement>): void => {
    const box = boxRef.current?.getBoundingClientRect()
    if (event.button !== 0 || !box) return
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
    // Pega a alça de onde o dedo/mouse está: ela não "pula" para o ponteiro.
    const grab = event.clientX - box.left - timeToX(handle === 'in' ? start : end, duration, box.width)
    drag.current = { handle, grab, value: handle === 'in' ? start : trim.trimOut, moved: false }
    setDragging(handle)
  }

  const pointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (!current) return
    const value = valueAt(current.handle, event.clientX, current.grab)
    if (value === current.value) return
    current.value = value
    current.moved = true
    onDraft(current.handle === 'in' ? { trimIn: value ?? 0, trimOut: trim.trimOut } : { trimIn: trim.trimIn, trimOut: value })
  }

  const keyDown = (handle: Handle) => (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !event.shiftKey && drag.current) {
      // Esc no meio do arrasto: a alça volta e nada é gravado (o editor continua aberto).
      event.preventDefault()
      event.stopPropagation()
      finish(false)
      return
    }
    const move = keyMove(event.key, event.shiftKey)
    if (move === null || drag.current || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    setFocused(handle)
    onCommit(
      handle === 'in'
        ? { trimIn: nudgeStart(move, start, duration, trim.trimOut) }
        : { trimOut: nudgeEnd(move, end, duration, trim.trimIn) },
    )
  }

  const grips = gripAreas(timeToX(start, duration, size.width), timeToX(end, duration, size.width))
  const shown = dragging ?? focused
  const shownX = shown === 'in' ? grips.in.line : grips.out.line
  const shownText = shown === 'out' && trim.trimOut === null ? 'até o fim' : clockText(shown === 'in' ? start : end)

  const renderHandle = (handle: Handle) => {
    const area = grips[handle]
    const line = area.line - area.left
    const value = handle === 'in' ? start : end
    const min = handle === 'in' ? 0 : Math.min(duration, minEnd(trim.trimIn))
    const max = handle === 'in' ? maxStart(duration, trim.trimOut) : duration
    const spoken = handle === 'out' && trim.trimOut === null ? `até o fim, ${spokenTime(value)}` : spokenTime(value)
    // Colchete: "[" no Começo, "]" no Fim, com as pontas voltadas para dentro do trecho.
    const tip = handle === 'in' ? line - 1 : line - 9
    return (
      <div
        key={handle}
        role="slider"
        tabIndex={0}
        aria-label={handle === 'in' ? 'Alça do Começo' : 'Alça do Fim'}
        aria-orientation="horizontal"
        aria-valuemin={round1(min)}
        aria-valuemax={round1(max)}
        aria-valuenow={round1(value)}
        aria-valuetext={spoken}
        onPointerDown={pointerDown(handle)}
        onPointerMove={pointerMove}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onLostPointerCapture={() => finish(false)}
        onKeyDown={keyDown(handle)}
        onFocus={(event) => setFocused(event.currentTarget.matches(':focus-visible') ? handle : null)}
        onBlur={() => setFocused(null)}
        className="absolute inset-y-0 z-20 cursor-ew-resize rounded-sm"
        style={{ left: area.left, width: area.width }}
      >
        <span aria-hidden className={`absolute inset-y-0 bg-ink ${dragging === handle ? 'w-[3px]' : 'w-0.5'}`} style={{ left: line - 1 }} />
        <span aria-hidden className="absolute top-0 h-[3px] w-2.5 bg-ink" style={{ left: tip }} />
        <span aria-hidden className="absolute bottom-0 h-[3px] w-2.5 bg-ink" style={{ left: tip }} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1">
      <div ref={boxRef} className="relative h-28 touch-none select-none rounded-md bg-base ring-1 ring-line">
        <canvas
          ref={canvasRef}
          aria-hidden
          title={onPlayFrom ? 'Clique para ouvir a partir deste ponto' : undefined}
          onClick={(event) => {
            if (!onPlayFrom || !interactive) return
            const box = event.currentTarget.getBoundingClientRect()
            onPlayFrom(xToTime(event.clientX - box.left, duration, box.width))
          }}
          className={`absolute inset-0 h-full w-full rounded-md ${onPlayFrom ? 'cursor-pointer' : ''}`}
        />
        <div
          ref={cursorRef}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-0.5 bg-go opacity-0 shadow-[0_0_6px_var(--color-go)]"
        />
        {interactive && renderHandle('in')}
        {interactive && renderHandle('out')}
        {interactive && shown && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1.5 z-30 -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 font-mono text-xs font-semibold whitespace-nowrap tabular-nums text-base shadow-md shadow-black/40"
            style={{ left: Math.min(size.width - 34, Math.max(34, shownX)) }}
          >
            {shownText}
          </span>
        )}
        <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center">
          {message && <span className="rounded bg-base/85 px-2 py-1 text-xs font-semibold text-dim">{message}</span>}
        </div>
      </div>
      {interactive && <Ruler duration={duration} width={size.width} step={gridStep} />}
    </div>
  )
}

/** Marcas de tempo embaixo da onda (as linhas finas da régua são desenhadas no canvas). */
function Ruler({ duration, width, step }: { duration: number; width: number; step: number }) {
  const ticks: number[] = []
  for (let k = 0; k * step <= duration; k++) ticks.push(k * step)
  const label = (t: number): string => (step < 1 ? clockText(t) : formatDuration(t))
  return (
    <div aria-hidden className="relative h-3.5 font-mono text-[10px] leading-none tabular-nums text-faint">
      {ticks.map((t) => {
        const x = timeToX(t, duration, width)
        if (x > width - 20) return null
        return (
          <span key={t} className={`absolute top-0.5 ${x < 20 ? '' : '-translate-x-1/2'}`} style={{ left: x }}>
            {label(t)}
          </span>
        )
      })}
    </div>
  )
}
