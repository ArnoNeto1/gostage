import { Pause, Play } from 'lucide-react'
import { useRef, useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { playRegion } from '../../audio/decisions'
import { rowMedia } from '../../audio/mediaSource'
import { clampVideoTrim } from '../../domain/screen'
import type { Cue } from '../../domain/types'
import { formatDuration } from '../../lib/time'
import { mediaUrl } from '../../projector/mediaBridge'
import { TextButton } from '../common/buttons'
import { TimeInput } from '../common/TimeInput'

type Trim = Pick<Cue, 'trimIn' | 'trimOut'>

const time = (seconds: number): string => (Number.isFinite(seconds) ? formatDuration(seconds) : '--:--')

/**
 * "Trecho que toca" da linha de vídeo: sem forma de onda, uma barra de tempo com o quadro atual (prévia
 * da imagem, sem som). O Começo e o Fim são marcados na barra ("Marcar começo aqui") ou digitados (mm:ss).
 */
export function VideoTrim({ cue, update }: { cue: Cue; update: (patch: Partial<Cue>) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [position, setPosition] = useState(cue.trimIn)
  const [playing, setPlaying] = useState(false)
  const video = cue.video
  const present = rowMedia(cue, AudioEngine.get().registry) === 'ready'
  const [loaded, setLoaded] = useState(0)
  const duration = video && video.duration > 0 ? video.duration : loaded
  const region = playRegion(duration, cue.trimIn, cue.trimOut)
  const set = (patch: Partial<Trim>): void => update(clampVideoTrim({ trimIn: cue.trimIn, trimOut: cue.trimOut, ...patch }, duration))

  const seek = (seconds: number): void => {
    setPosition(seconds)
    if (videoRef.current) videoRef.current.currentTime = seconds
  }
  const togglePlay = (): void => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) void el.play().catch(() => undefined)
    else el.pause()
  }
  const percent = (s: number): string => `${duration > 0 ? (Math.min(s, duration) / duration) * 100 : 0}%`

  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-dim">Trecho que toca</legend>
      {video && present ? (
        <div className="flex flex-wrap items-start gap-4">
          {/* crossOrigin antes do src: a pasta "midia" é outra origem. Mudo: a prévia é só da imagem. */}
          <video
            ref={videoRef}
            crossOrigin="anonymous"
            src={mediaUrl(video.file)}
            muted
            preload="metadata"
            onLoadedMetadata={(e) => {
              const el = e.currentTarget
              if (Number.isFinite(el.duration)) setLoaded(el.duration)
              el.currentTime = cue.trimIn // a prévia abre no Começo do trecho
            }}
            onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            className="aspect-video w-72 shrink-0 rounded-md bg-black"
          />
          <div className="flex min-w-64 flex-1 flex-col gap-2">
            <input
              type="range"
              min={0}
              max={duration > 0 ? duration : 0}
              step={0.1}
              value={Math.min(position, duration)}
              disabled={duration <= 0}
              aria-label="Ponto do vídeo"
              onChange={(e) => seek(Number(e.target.value))}
              className="w-full"
            />
            {/* O trecho que toca (verde), embaixo da barra. */}
            <div aria-hidden className="relative h-2 rounded-full bg-base ring-1 ring-line">
              <div
                className="absolute inset-y-0 rounded-full bg-go"
                style={{ left: percent(cue.trimIn), right: `calc(100% - ${percent(cue.trimOut ?? duration)})` }}
              />
            </div>
            <div className="flex items-center gap-2 font-mono text-sm tabular-nums text-dim">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? 'Pausar a prévia' : 'Tocar a prévia (sem som)'}
                className="rounded p-1 text-ink hover:bg-panel-2"
              >
                {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
              </button>
              {time(position)} / {time(duration)}
            </div>
            <div className="flex flex-wrap gap-2">
              <TextButton onClick={() => set({ trimIn: Math.round(position * 10) / 10 })}>Marcar começo aqui</TextButton>
              <TextButton onClick={() => set({ trimOut: Math.round(position * 10) / 10 })}>Marcar fim aqui</TextButton>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-sm font-semibold text-stop">Vídeo não está neste computador. Use "Apontar arquivo" na linha do roteiro.</p>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <span className="flex items-center gap-2">
          <span className="text-sm text-dim">Começo</span>
          <TimeInput ariaLabel="Começo do trecho" value={cue.trimIn} onCommit={(v) => set({ trimIn: v ?? 0 })} />
        </span>
        <span className="flex items-center gap-2">
          <span className="text-sm text-dim">Fim</span>
          <TimeInput ariaLabel="Fim do trecho" value={cue.trimOut} placeholder="até o fim" onCommit={(v) => set({ trimOut: v })} />
        </span>
      </div>
      <p className="text-xs text-faint">
        Toca {time(region.length)} de {time(duration)}. Arraste a barra até o ponto e marque, ou digite em minutos e segundos,
        como 1:23,5.
      </p>
    </fieldset>
  )
}
