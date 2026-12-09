import { IterationCcw, Square } from 'lucide-react'
import { useRef, useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { isPreviewId } from '../../audio/decisions'
import type { ChannelInfo, ChannelStatus } from '../../audio/types'
import { isDesktopApp } from '../../app/desktopBridge'
import { lowerButton, lowerLine } from '../../app/lowerText'
import { PAD_COLORS, padHotkey } from '../../domain/defaults'
import type { Pad } from '../../domain/types'
import { useChannelTimeline } from '../../hooks/useChannelTimeline'
import { useFrame } from '../../hooks/useFrame'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectorStore } from '../../store/projectorStore'
import { useProjectStore } from '../../store/projectStore'
import { IconButton, TextButton } from '../common/buttons'
import { countdownSlot } from '../cues/liveText'
import { ScreenItems, usePhotoEntries } from './ScreenItems'
import { ScreenPreview } from './ScreenPreview'

const EMPTY_PADS: Pad[] = []

const STATUS_DOT: Record<ChannelStatus, string> = {
  loading: 'bg-faint',
  playing: 'bg-go',
  paused: 'bg-warn',
  fading: 'bg-warn',
  stopping: 'bg-stop',
  ended: 'bg-faint',
  error: 'bg-stop',
}

/**
 * Tudo o que está soando agora — cues do roteiro, prévias e pads — com Fade, Stop e volume
 * à mão, mesmo quando a cue está fora da parte visível do roteiro.
 */
export function NowPlaying() {
  const channels = usePlaybackStore((s) => s.engine.channels)
  const padVoices = usePlaybackStore((s) => s.engine.padVoices)
  const pads = useProjectStore((s) => s.project?.pads ?? EMPTY_PADS)
  const activePads = pads.filter((p) => (padVoices[p.id] ?? 0) > 0)
  const screenItems = usePhotoEntries()
  const total = channels.length + activePads.length + screenItems.length
  const screenOpen = useProjectorStore((s) => s.open) && isDesktopApp()

  return (
    <section aria-label="Tocando agora" className="flex max-h-[45%] min-h-0 shrink-0 flex-col rounded-xl border border-line bg-panel">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
        <h2 className="font-display text-2xl font-semibold">Tocando agora</h2>
        <span className={`font-mono text-lg font-bold tabular-nums ${total > 0 ? 'text-go' : 'text-faint'}`}>{total}</span>
      </div>
      {screenOpen && <ScreenPreview />}
      {total === 0 ? (
        <p className="px-4 py-3 text-sm text-faint">Nada tocando.</p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-1.5 overflow-y-auto p-2">
          {channels.map((channel) => (
            <ChannelItem key={channel.id} channel={channel} />
          ))}
          {activePads.map((pad) => (
            <PadItem key={pad.id} pad={pad} voices={padVoices[pad.id] ?? 0} />
          ))}
          <ScreenItems entries={screenItems} />
        </ul>
      )}
    </section>
  )
}

const fadeHint = (seconds: number): string => `Abaixa até sumir em ${seconds.toLocaleString('pt-BR')} s`

function ChannelItem({ channel }: { channel: ChannelInfo }) {
  const engine = AudioEngine.get()
  const manualFade = useProjectStore((s) => s.project?.settings.manualFadeOut ?? 2.5)
  const countdownRef = useRef<HTMLSpanElement>(null)
  const fillRef = useRef<HTMLSpanElement>(null)
  useChannelTimeline(channel.id, channel.loop, { countdown: countdownRef, fill: fillRef })
  const preview = isPreviewId(channel.cueId)
  // Repetindo o trecho, "repetindo trecho" no lugar do contador (o fim só chega depois do TOCAR).
  const slot = countdownSlot(channel)
  const lower = lowerButton(channel)
  const lowerNote = lowerLine(channel)

  // Clicar no nome rola o roteiro até a cue (ela pode estar fora da área visível).
  const reveal = (): void => {
    if (preview) return
    document.querySelector(`[data-cue-id="${channel.cueId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  return (
    <li className="rounded-lg border border-line bg-panel-2 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[channel.status]}`} />
        <button
          type="button"
          onClick={reveal}
          title={preview ? undefined : 'Mostrar no roteiro'}
          className="min-w-0 flex-1 truncate text-left font-display text-lg font-semibold hover:underline"
        >
          {channel.name}
        </button>
        {lowerNote && <span className="shrink-0 text-sm font-semibold text-warn">{lowerNote}</span>}
        {/* keys distintas: o contador é escrito direto no DOM, não pode herdar o nó da nota. */}
        {slot ? (
          <span key="vamp" className="flex shrink-0 items-center gap-1 text-sm font-semibold text-vamp">
            <IterationCcw size={13} aria-hidden />
            {slot}
          </span>
        ) : (
          <span key="countdown" ref={countdownRef} className="countdown font-mono text-lg font-bold tabular-nums" />
        )}
      </div>
      <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-base">
        <span
          ref={fillRef}
          className={`absolute inset-0 origin-left ${channel.status === 'playing' ? 'bg-go' : 'bg-warn'}`}
          style={{ transform: 'scaleX(0)' }}
        />
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.01}
          value={channel.volume}
          aria-label={`Volume de ${channel.name}`}
          onChange={(event) => engine.setChannelVolume(channel.id, Number(event.target.value))}
          className="min-w-0 flex-1"
        />
        <span className="w-10 text-right font-mono text-xs tabular-nums text-dim">{Math.round(channel.volume * 100)}%</span>
        <TextButton
          tone="warn"
          disabled={lower.disabled}
          title={lower.action === 'raise' ? 'Volta ao volume normal' : 'Abaixa e a música continua, no jeito escolhido nos Ajustes'}
          onClick={() => (lower.action === 'raise' ? engine.raiseChannel(channel.id) : engine.lowerChannel(channel.id))}
        >
          {lower.label}
        </TextButton>
        <TextButton tone="warn" title={`${fadeHint(manualFade)} e para`} onClick={() => engine.fadeOutChannel(channel.id)}>
          Abaixar e parar
        </TextButton>
        <IconButton label={`Parar ${channel.name}`} tone="stop" onClick={() => engine.stopChannel(channel.id)}>
          <Square size={14} fill="currentColor" aria-hidden />
        </IconButton>
      </div>
    </li>
  )
}

function PadItem({ pad, voices }: { pad: Pad; voices: number }) {
  const engine = AudioEngine.get()
  const manualFade = useProjectStore((s) => s.project?.settings.manualFadeOut ?? 2.5)
  const fillRef = useRef<HTMLSpanElement>(null)
  // Volume ao vivo deste toque: não muda o volume salvo do pad (o próximo toque usa o salvo).
  const [volume, setVolume] = useState(pad.volume)
  const color = PAD_COLORS[pad.color]

  useFrame(() => {
    const fill = fillRef.current
    if (!fill) return
    const progress = engine.readPadProgress(pad.id)
    fill.style.transform = `scaleX(${progress < 0 ? 0 : progress})`
  })

  return (
    <li className="rounded-lg border border-line bg-panel-2 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
        <span className="min-w-0 flex-1 truncate font-display text-lg font-semibold">{pad.name}</span>
        <span className="text-xs text-dim">
          Efeito {pad.bank}
          {padHotkey(pad.slot)}
          {voices > 1 ? `, ${voices} vozes` : ''}
        </span>
      </div>
      <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-base">
        <span ref={fillRef} className="absolute inset-0 origin-left" style={{ backgroundColor: color, transform: 'scaleX(0)' }} />
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.01}
          value={volume}
          aria-label={`Volume de ${pad.name} agora`}
          onChange={(event) => {
            const next = Number(event.target.value)
            setVolume(next)
            engine.setPadVolume(pad.id, next)
          }}
          className="min-w-0 flex-1"
        />
        <span className="w-10 text-right font-mono text-xs tabular-nums text-dim">{Math.round(volume * 100)}%</span>
        <TextButton tone="warn" title={fadeHint(manualFade)} onClick={() => engine.fadeOutPad(pad.id, manualFade)}>
          Abaixar
        </TextButton>
        <IconButton label={`Parar ${pad.name}`} tone="stop" onClick={() => engine.stopPad(pad.id)}>
          <Square size={14} fill="currentColor" aria-hidden />
        </IconButton>
      </div>
    </li>
  )
}
