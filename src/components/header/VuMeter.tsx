import { useEffect, useMemo, useRef } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { DB_FLOOR, linToDb, meterBallistics, meterPosition } from '../../audio/metering'
import { createMeterReading } from '../../audio/types'
import { useFrame } from '../../hooks/useFrame'

const FLOOR_DB = -60
const YELLOW_DB = -18
const RED_DB = -6
const RMS_RELEASE_DB_S = 26
const PEAK_RELEASE_DB_S = 20
const PEAK_HOLD_MS = 1200
const CLIP_LATCH_MS = 2000
const LIMIT_SHOW_DB = -0.5
const SCALE_DB = [-48, -36, -24, -18, -12, -6, -3, 0]
const LABEL_HEIGHT = 12
const BAR_GAP = 3

interface MeterChannel {
  rms: number
  peak: number
  peakAt: number
}

interface Palette {
  go: string
  warn: string
  stop: string
  faint: string
  track: string
}

const position = (db: number): number => meterPosition(db, FLOOR_DB)

function zoneColor(db: number, palette: Palette): string {
  if (db >= RED_DB) return palette.stop
  if (db >= YELLOW_DB) return palette.warn
  return palette.go
}

function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback
  return {
    go: read('--color-go', '#2fb869'),
    warn: read('--color-warn', '#e8a23a'),
    stop: read('--color-stop', '#e5484d'),
    faint: read('--color-faint', '#5b6679'),
    track: read('--color-base', '#0b0e14'),
  }
}

function drawBar(ctx: CanvasRenderingContext2D, width: number, y: number, height: number, ch: MeterChannel, palette: Palette): void {
  const zones: Array<[number, number, string]> = [
    [FLOOR_DB, YELLOW_DB, palette.go],
    [YELLOW_DB, RED_DB, palette.warn],
    [RED_DB, 0, palette.stop],
  ]
  ctx.fillStyle = palette.track
  ctx.fillRect(0, y, width, height)
  const lit = position(ch.rms) * width
  for (const [from, to, color] of zones) {
    const x0 = position(from) * width
    const x1 = position(to) * width
    ctx.globalAlpha = 0.16
    ctx.fillStyle = color
    ctx.fillRect(x0, y, x1 - x0, height)
    if (lit > x0) {
      ctx.globalAlpha = 1
      ctx.fillRect(x0, y, Math.min(lit, x1) - x0, height)
    }
  }
  ctx.globalAlpha = 1
  // Segmentação estilo LED de console.
  ctx.fillStyle = palette.track
  for (let x = 3; x < width; x += 4) ctx.fillRect(x, y, 1, height)
  // Indicador de pico.
  if (ch.peak > FLOOR_DB) {
    ctx.fillStyle = zoneColor(ch.peak, palette)
    ctx.fillRect(Math.max(0, position(ch.peak) * width - 2), y, 2, height)
  }
}

function drawScale(ctx: CanvasRenderingContext2D, width: number, y: number, palette: Palette): void {
  ctx.fillStyle = palette.faint
  ctx.font = '500 10px "Red Hat Mono", ui-monospace, monospace'
  ctx.textBaseline = 'top'
  for (const db of SCALE_DB) {
    const label = db === 0 ? '0' : String(db)
    const x = position(db) * width
    const w = ctx.measureText(label).width
    ctx.fillText(label, Math.min(width - w, Math.max(0, x - w / 2)), y)
  }
}

/** VU estéreo do sinal final (canvas + rAF): verde até −18 dBFS, amarelo até −6, vermelho acima; pico segura 1,2 s. */
export function VuMeter() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const countRef = useRef<HTMLSpanElement>(null)
  const clipRef = useRef<HTMLSpanElement>(null)
  const limitRef = useRef<HTMLSpanElement>(null)
  const reading = useMemo(() => createMeterReading(), [])
  const state = useRef({
    L: { rms: DB_FLOOR, peak: DB_FLOOR, peakAt: 0 } as MeterChannel,
    R: { rms: DB_FLOOR, peak: DB_FLOOR, peakAt: 0 } as MeterChannel,
    last: 0,
    clipUntil: 0,
    count: -1,
    width: 0,
    height: 0,
    dpr: 1,
    palette: null as Palette | null,
  })

  // Canvas nítido (devicePixelRatio) e do tamanho do contêiner.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const resize = (): void => {
      const dpr = window.devicePixelRatio || 1
      const rect = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.round(rect.width * dpr))
      canvas.height = Math.max(1, Math.round(rect.height * dpr))
      Object.assign(state.current, { width: rect.width, height: rect.height, dpr })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  useFrame((now) => {
    const s = state.current
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || s.width === 0) return
    s.palette ??= readPalette()
    const engine = AudioEngine.get()
    engine.readMeters(reading)
    const dt = s.last ? (now - s.last) / 1000 : 0
    s.last = now

    const update = (ch: MeterChannel, rmsLin: number, peakLin: number): void => {
      ch.rms = meterBallistics(ch.rms, linToDb(rmsLin), dt, RMS_RELEASE_DB_S)
      const peakDb = linToDb(peakLin)
      if (peakDb >= ch.peak) {
        ch.peak = peakDb
        ch.peakAt = now
      } else if (now - ch.peakAt > PEAK_HOLD_MS) {
        ch.peak = meterBallistics(ch.peak, peakDb, dt, PEAK_RELEASE_DB_S)
      }
    }
    update(s.L, reading.rmsL, reading.peakL)
    update(s.R, reading.rmsR, reading.peakR)
    if (reading.clip) s.clipUntil = now + CLIP_LATCH_MS

    ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0)
    ctx.clearRect(0, 0, s.width, s.height)
    const barHeight = (s.height - LABEL_HEIGHT - BAR_GAP * 2) / 2
    drawBar(ctx, s.width, 0, barHeight, s.L, s.palette)
    drawBar(ctx, s.width, barHeight + BAR_GAP, barHeight, s.R, s.palette)
    drawScale(ctx, s.width, barHeight * 2 + BAR_GAP * 2, s.palette)

    // Indicadores em DOM: só escreve quando muda.
    const count = engine.getActiveCount()
    if (count !== s.count && countRef.current) {
      s.count = count
      countRef.current.textContent = String(count)
    }
    const clipOn = String(now < s.clipUntil)
    if (clipRef.current && clipRef.current.dataset.on !== clipOn) clipRef.current.dataset.on = clipOn
    const limitOn = String(reading.reductionDb < LIMIT_SHOW_DB)
    if (limitRef.current && limitRef.current.dataset.on !== limitOn) limitRef.current.dataset.on = limitOn
  })

  return (
    // Largura mínima de verdade (não min-w-0) e igual à soma das partes (6 + 64 + 48 + 64 + 3 × 12):
    // sem espaço, o medidor desce de linha em vez de passar por cima do relógio.
    <div className="flex min-w-[218px] flex-1 items-center gap-3">
      <div className="flex flex-col gap-[3px] pb-3 font-mono text-[10px] font-medium leading-none text-faint" aria-hidden>
        <span className="flex h-[13px] items-center" title="Esquerdo">E</span>
        <span className="flex h-[13px] items-center" title="Direito">D</span>
      </div>
      <canvas ref={canvasRef} className="h-[44px] w-16 min-w-16 flex-1" role="img" aria-label="Medidor de nível estéreo" />
      <div className="flex flex-col gap-1">
        <span
          ref={clipRef}
          data-on="false"
          title="O sinal está batendo no teto: abaixe o volume"
          className="rounded px-1.5 py-0.5 text-center font-mono text-[10px] font-bold text-faint ring-1 ring-line data-[on=true]:bg-stop data-[on=true]:text-white data-[on=true]:ring-stop"
        >
          PICO
        </span>
        <span
          ref={limitRef}
          data-on="false"
          title="O limitador está segurando picos"
          className="rounded px-1.5 py-0.5 text-center font-mono text-[10px] font-bold text-faint ring-1 ring-line data-[on=true]:bg-warn data-[on=true]:text-base data-[on=true]:ring-warn"
        >
          LIMITE
        </span>
      </div>
      <div className="flex w-16 flex-col items-center leading-none" aria-live="off">
        <span ref={countRef} className="font-mono text-3xl font-bold tabular-nums">
          0
        </span>
        <span className="mt-1 text-xs text-dim">tocando</span>
      </div>
    </div>
  )
}
