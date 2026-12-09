import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowRightLeft,
  Check,
  Copy,
  CornerRightDown,
  Film,
  FolderSearch,
  GripVertical,
  IterationCcw,
  Minus,
  MonitorPlay,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  Square,
  Trash,
  TrendingDown,
} from 'lucide-react'
import { memo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { playRegion } from '../../audio/decisions'
import { rowMedia } from '../../audio/mediaSource'
import type { ChannelInfo } from '../../audio/types'
import { playNow, selectCue } from '../../app/controller'
import { lowerButton, lowerLine } from '../../app/lowerText'
import { relinkCueVideo } from '../../app/screenVideo'
import { TAGS } from '../../domain/defaults'
import { cueMediaDuration, isVideoCue, SCREEN_VIDEO_ACCEPT_ATTR } from '../../domain/screen'
import { effectiveFollow } from '../../domain/sequence'
import type { Cue } from '../../domain/types'
import { isFlatEq } from '../../domain/validation'
import { useChannelTimeline } from '../../hooks/useChannelTimeline'
import { useCueChannels } from '../../hooks/useCueChannels'
import { formatDuration } from '../../lib/time'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { FollowMarker } from './FollowMarker'
import { MoveToListMenu } from './MoveToListMenu'
import { countdownSlot, vampBadge } from './liveText'
import { WaitTarget } from './WaitText'
import { useSeekDrag } from './useSeekDrag'
import { canStep, stepVolume } from './volumeStep'
import { ConfirmButton, IconButton, TextButton } from '../common/buttons'
import { describeEq } from '../common/EqFields'

type RowStatus = 'ready' | 'next' | 'noAudio' | 'loading' | 'playing' | 'fading' | 'paused' | 'played'

const STATUS_LABEL: Record<RowStatus, string> = {
  ready: 'Pronta',
  next: 'Próxima',
  noAudio: 'Sem áudio',
  loading: 'Carregando',
  playing: 'Tocando',
  fading: 'Abaixando',
  paused: 'Pausada',
  played: 'Já tocada',
}

const STATUS_CLASS: Record<RowStatus, string> = {
  ready: 'text-dim',
  next: 'text-select',
  noAudio: 'text-stop',
  loading: 'text-dim',
  playing: 'text-go',
  fading: 'text-warn',
  paused: 'text-warn',
  played: 'text-go/70',
}

function rowStatus(channel: ChannelInfo | null, played: boolean, hasAudio: boolean, selected: boolean): RowStatus {
  if (channel) {
    if (channel.status === 'loading') return 'loading'
    if (channel.status === 'playing') return 'playing'
    if (channel.status === 'paused') return 'paused'
    return 'fading'
  }
  if (!hasAudio) return 'noAudio'
  if (selected) return 'next'
  return played ? 'played' : 'ready'
}

/** Controles dentro da linha não selecionam a linha (isso mudaria o alvo do GO). */
const keepRow = (event: MouseEvent): void => event.stopPropagation()

const seconds = (value: number): string => `${value.toLocaleString('pt-BR')} s`

interface CueRowProps {
  cue: Cue
  index: number
  selected: boolean
  /** A linha está dentro de um Tocar juntas: recuo e barra do grupo. */
  inGroup: boolean
  /** A linha de baixo é um passo: a faixa não emenda nele, então o selo some. */
  nextIsStep: boolean
}

/**
 * Uma cue do roteiro. Parada, ocupa uma linha (nome, deixa, duração); tocando, ganha
 * contador regressivo, barra de progresso e os controles do disparo.
 */
export const CueRow = memo(function CueRow({ cue, index, selected, inGroup, nextIsStep }: CueRowProps) {
  const sortable = useSortable({ id: cue.id })
  const channels = useCueChannels(cue.id)
  const channel = channels.length > 0 ? channels[channels.length - 1] : null
  const played = usePlaybackStore((s) => s.played[cue.id] !== undefined)
  const marked = useUiStore((s) => s.markedCueIds.includes(cue.id))
  const duration = useProjectStore((s) => cueMediaDuration(cue, s.assets))
  // Linha de vídeo: o arquivo pode faltar neste computador (evento aberto em outro, arquivo apagado).
  const media = rowMedia(cue, AudioEngine.get().registry)
  const status = rowStatus(channel, played, media === 'ready', selected)
  const region = playRegion(duration, cue.trimIn, cue.trimOut)
  const tag = TAGS[cue.tag]

  const countdownRef = useRef<HTMLSpanElement>(null)
  const fillRef = useRef<HTMLDivElement>(null)
  const elapsedRef = useRef<HTMLSpanElement>(null)
  useChannelTimeline(channel?.id ?? null, channel?.loop ?? false, {
    countdown: countdownRef,
    fill: fillRef,
    elapsed: elapsedRef,
  })
  // Repetindo o trecho, "repetindo trecho" no lugar do contador (o fim só chega depois do TOCAR).
  const slot = countdownSlot(channel)

  const frame =
    status === 'playing'
      ? 'border-go motion-safe:animate-live'
      : status === 'fading' || status === 'paused'
        ? 'border-warn'
        : selected
          ? 'border-select'
          : 'border-line'

  return (
    <li
      ref={sortable.setNodeRef}
      data-cue-id={cue.id}
      aria-current={selected ? 'step' : undefined}
      style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
      onClick={() => selectCue(cue.id)}
      onDoubleClick={() => useUiStore.getState().openEditor(cue.id)}
      className={`group relative flex shrink-0 overflow-hidden rounded-lg border-2 ${frame} ${selected ? 'bg-select/10' : 'bg-panel-2'} ${inGroup ? 'ml-5' : ''} ${
        sortable.isDragging ? 'z-10 opacity-90 shadow-2xl shadow-black/60' : ''
      }`}
    >
      <span aria-hidden className={`w-2 shrink-0 ${inGroup ? 'border-l-4 border-vamp' : ''}`} style={{ backgroundColor: tag.color }} />
      <div className="flex min-w-0 flex-1 flex-col gap-2 py-2 pr-3 pl-1.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            ref={sortable.setActivatorNodeRef}
            {...sortable.attributes}
            {...sortable.listeners}
            onClick={keepRow}
            aria-label={`Arrastar ${cue.name} para outra posição`}
            className="cursor-grab touch-none rounded p-0.5 text-faint hover:text-ink active:cursor-grabbing"
          >
            <GripVertical size={18} aria-hidden />
          </button>
          {/* Marcar para "Tocar juntas": não seleciona a linha nem abre o editor (o arraste é só da alça). */}
          <input
            type="checkbox"
            checked={marked}
            onChange={() => useUiStore.getState().toggleMarked(cue.id)}
            onClick={keepRow}
            onDoubleClick={keepRow}
            aria-label={`Marcar ${cue.name} para tocar junto`}
            title="Marcar para tocar junto"
            className="h-5 w-5 shrink-0 cursor-pointer"
          />
          <span className="w-9 shrink-0 text-center font-mono text-xl font-bold tabular-nums text-dim">
            {String(index + 1).padStart(2, '0')}
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="min-w-0 truncate font-display text-2xl font-semibold leading-tight">{cue.name}</h3>
              <CueBadges cue={cue} tagLabel={tag.label} tagColor={tag.color} nextIsStep={nextIsStep} />
            </div>
            <WaitTarget cueId={cue.id} className="block text-sm font-semibold leading-tight text-warn" />
            {media === 'missingVideo' && <MissingVideo cueId={cue.id} />}
            {cue.note && <p className="mt-0.5 line-clamp-2 text-[15px] leading-snug text-[#f2d9a8]">{cue.note}</p>}
          </div>

          {!channel && <RowActions cue={cue} selected={selected} canPlay={media === 'ready'} />}

          <div className="flex w-[7.5rem] shrink-0 flex-col items-end">
            <span className={`flex items-center gap-1 text-sm font-semibold ${STATUS_CLASS[status]}`}>
              {status === 'played' && <Check size={14} aria-hidden />}
              {(channel && lowerLine(channel)) ?? (media === 'missingVideo' ? 'Sem vídeo' : STATUS_LABEL[status])}
              {channels.length > 1 && ` (${channels.length}×)`}
            </span>
            {/* keys distintas: o contador é escrito direto no DOM, não pode herdar o nó da duração nem o da nota. */}
            {channel && slot ? (
              <span key="vamp" className="min-h-[2.25rem] text-right text-sm leading-tight font-semibold text-vamp">
                <IterationCcw size={14} className="mr-1 inline-block align-[-2px]" aria-hidden />
                {slot}
              </span>
            ) : channel ? (
              <span key="countdown" ref={countdownRef} className="countdown font-mono text-3xl leading-tight font-bold tabular-nums" />
            ) : (
              <span key="duration" className="font-mono text-2xl leading-tight font-medium tabular-nums text-dim">
                {Number.isFinite(region.length) ? formatDuration(region.length) : '--:--'}
              </span>
            )}
          </div>
        </div>

        {channel && (
          <ChannelControls channel={channel} fillRef={fillRef} elapsedRef={elapsedRef} total={region.length} canLoop={!isVideoCue(cue)} />
        )}
      </div>
    </li>
  )
})

function Badge({ icon, title, children }: { icon?: ReactNode; title?: string; children: ReactNode }) {
  return (
    <span title={title} className="flex shrink-0 items-center gap-1 rounded bg-base/70 px-1.5 py-0.5 text-dim ring-1 ring-line">
      {icon}
      {children}
    </span>
  )
}

function CueBadges({ cue, tagLabel, tagColor, nextIsStep }: { cue: Cue; tagLabel: string; tagColor: string; nextIsStep: boolean }) {
  const trimmed = cue.trimIn > 0 || cue.trimOut !== null
  const lists = useProjectStore((s) => s.project?.lists)
  const follow = lists ? effectiveFollow(cue, lists) : cue
  const vamp = vampBadge(cue)
  return (
    <span className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden text-xs font-medium">
      <span className="shrink-0 rounded px-1.5 py-0.5" style={{ color: tagColor, backgroundColor: `${tagColor}22` }}>
        {tagLabel}
      </span>
      {isVideoCue(cue) && <Badge icon={<Film size={12} aria-hidden />}>Vídeo</Badge>}
      {cue.screen && (
        <Badge icon={<MonitorPlay size={12} aria-hidden />}>{cue.screen.kind === 'photo' ? 'Foto no telão' : 'Vídeo no telão'}</Badge>
      )}
      {/* Logo depois da etiqueta: estreito, e a fileira corta o que não cabe (os últimos selos). */}
      {!isFlatEq(cue.eq) && (
        <Badge title={`Equalizador: ${describeEq(cue.eq)}`}>
          EQ<span className="sr-only"> (equalizador: {describeEq(cue.eq)})</span>
        </Badge>
      )}
      {cue.loop && <Badge icon={<Repeat size={12} aria-hidden />}>Repetir</Badge>}
      {vamp && <Badge icon={<IterationCcw size={12} aria-hidden />}>{vamp}</Badge>}
      {follow.autoFollow && !cue.loop && !nextIsStep && (
        <Badge icon={<CornerRightDown size={12} aria-hidden />}>Emenda na próxima {seconds(follow.autoFollowSeconds)}</Badge>
      )}
      {cue.transition === 'fadeOutOthers' && (
        <Badge icon={<TrendingDown size={12} aria-hidden />}>Abaixar as anteriores</Badge>
      )}
      {cue.transition === 'crossfade' && (
        <Badge icon={<ArrowRightLeft size={12} aria-hidden />}>Transição cruzada {seconds(cue.crossfadeDuration)}</Badge>
      )}
      {cue.volume !== 1 && <Badge>{Math.round(cue.volume * 100)}%</Badge>}
      {trimmed && (
        <Badge>
          {formatDuration(cue.trimIn)} a {cue.trimOut === null ? 'fim' : formatDuration(cue.trimOut)}
        </Badge>
      )}
      {cue.fadeIn > 0 && <Badge>Entra em {seconds(cue.fadeIn)}</Badge>}
    </span>
  )
}

/** Linha de vídeo cujo arquivo não está neste computador: o aviso e "Apontar arquivo" (copia de novo). */
function MissingVideo({ cueId }: { cueId: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  return (
    <span className="mt-0.5 flex items-center gap-2 text-sm font-semibold text-stop" onClick={keepRow} onDoubleClick={keepRow}>
      Vídeo não está neste computador
      <TextButton disabled={busy} icon={<FolderSearch size={15} aria-hidden />} onClick={() => inputRef.current?.click()}>
        {busy ? 'Copiando o vídeo…' : 'Apontar arquivo'}
      </TextButton>
      <input
        ref={inputRef}
        type="file"
        accept={SCREEN_VIDEO_ACCEPT_ATTR}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          setBusy(true)
          void relinkCueVideo(cueId, file).finally(() => setBusy(false))
        }}
      />
    </span>
  )
}

/** Cue parada: tocar fora da sequência, editar, duplicar, excluir. */
function RowActions({ cue, selected, canPlay }: { cue: Cue; selected: boolean; canPlay: boolean }) {
  const store = useProjectStore.getState
  return (
    <div
      onClick={keepRow}
      onDoubleClick={keepRow}
      className={`flex shrink-0 items-center gap-1 transition-opacity ${
        selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      }`}
    >
      {canPlay && (
        <IconButton label="Tocar agora, fora da sequência" tone="go" onClick={() => playNow(cue)}>
          <Play size={16} aria-hidden />
        </IconButton>
      )}
      <IconButton label="Editar faixa" onClick={() => useUiStore.getState().openEditor(cue.id)}>
        <Pencil size={16} aria-hidden />
      </IconButton>
      <IconButton label="Duplicar faixa" onClick={() => store().duplicateCue(cue.id)}>
        <Copy size={16} aria-hidden />
      </IconButton>
      <MoveToListMenu cue={cue} />
      <ConfirmButton
        iconOnly
        icon={<Trash size={15} aria-hidden />}
        label="Excluir faixa"
        confirmLabel="Excluir?"
        onConfirm={() => store().removeCue(cue.id)}
      />
    </div>
  )
}

interface ChannelControlsProps {
  channel: ChannelInfo
  fillRef: RefObject<HTMLDivElement | null>
  elapsedRef: RefObject<HTMLSpanElement | null>
  total: number
  /** Linha de vídeo não repete: sem o botão Repetir. */
  canLoop: boolean
}

/** Controles do disparo em andamento: pausar, fade, parar, loop e volume ao vivo. */
function ChannelControls({ channel, fillRef, elapsedRef, total, canLoop }: ChannelControlsProps) {
  const engine = AudioEngine.get()
  const manualFade = useProjectStore((s) => s.project?.settings.manualFadeOut ?? 2.5)
  // Clicar ou arrastar na barra pula ao soltar.
  const seek = useSeekDrag(channel.id)
  const paused = channel.status === 'paused'
  const lower = lowerButton(channel)

  return (
    <div className="flex flex-col gap-2 pl-[3.25rem]" onClick={keepRow} onDoubleClick={keepRow}>
      {/* Área de pegar mais alta que a barra (o dedo acerta) sem mudar o desenho: -my compensa o py. */}
      <div
        {...seek.bind}
        tabIndex={-1}
        title="Clique ou arraste para pular para este ponto"
        className="relative -my-1.5 cursor-pointer touch-none py-1.5 outline-none"
      >
        <div className="relative h-3 overflow-hidden rounded-full bg-base ring-1 ring-line">
          <div
            ref={fillRef}
            className={`absolute inset-0 origin-left ${channel.status === 'playing' ? 'bg-go' : 'bg-warn'}`}
            style={{ transform: 'scaleX(0)' }}
          />
        </div>
        <FollowMarker channelId={channel.id} />
        {seek.preview && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0"
            style={{ left: `${seek.preview.fraction * 100}%` }}
          >
            <div className="absolute inset-y-0 -ml-px w-0.5 rounded-full bg-ink" />
            <span className="absolute bottom-full mb-1 -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 font-mono text-xs font-semibold whitespace-nowrap tabular-nums text-base shadow-md shadow-black/40">
              {formatDuration(seek.preview.elapsed)}
            </span>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton
          label={paused ? 'Continuar' : 'Pausar'}
          onClick={() => (paused ? engine.resumeChannel(channel.id) : engine.pauseChannel(channel.id))}
        >
          {paused ? <Play size={18} aria-hidden /> : <Pause size={18} aria-hidden />}
        </IconButton>
        <TextButton
          tone="warn"
          disabled={lower.disabled}
          title={lower.action === 'raise' ? 'Volta ao volume normal' : 'Abaixa e a música continua, no jeito escolhido nos Ajustes'}
          onClick={() => (lower.action === 'raise' ? engine.raiseChannel(channel.id) : engine.lowerChannel(channel.id))}
        >
          {lower.label}
        </TextButton>
        <TextButton
          tone="warn"
          title={`Abaixa até sumir em ${seconds(manualFade)} e para`}
          onClick={() => engine.fadeOutChannel(channel.id)}
        >
          Abaixar e parar
        </TextButton>
        <IconButton label="Parar" tone="stop" onClick={() => engine.stopChannel(channel.id)}>
          <Square size={15} fill="currentColor" aria-hidden />
        </IconButton>
        {canLoop && (
          <IconButton
            label={channel.loop ? 'Parar de repetir' : 'Repetir'}
            active={channel.loop}
            onClick={() => engine.setChannelLoop(channel.id, !channel.loop)}
          >
            <Repeat size={18} aria-hidden />
          </IconButton>
        )}
        {/* div, não label: um botão dentro de um label poderia ativar a barra ao ser clicado. */}
        <div className="ml-1 flex items-center gap-1.5 text-xs text-dim">
          <IconButton
            label="Diminuir o volume deste disparo"
            disabled={!canStep(channel.volume, -1)}
            onClick={() => engine.setChannelVolume(channel.id, stepVolume(channel.volume, -1))}
          >
            <Minus size={16} aria-hidden />
          </IconButton>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.01}
            value={channel.volume}
            aria-label="Volume deste disparo"
            onChange={(event) => engine.setChannelVolume(channel.id, Number(event.target.value))}
            className="w-28"
          />
          <IconButton
            label="Aumentar o volume deste disparo"
            disabled={!canStep(channel.volume, 1)}
            onClick={() => engine.setChannelVolume(channel.id, stepVolume(channel.volume, 1))}
          >
            <Plus size={16} aria-hidden />
          </IconButton>
          <span className="w-10 font-mono tabular-nums">{Math.round(channel.volume * 100)}%</span>
        </div>
        <span className="ml-auto font-mono text-sm tabular-nums text-dim">
          <span ref={elapsedRef}>0:00</span> / {Number.isFinite(total) ? formatDuration(total) : '--:--'}
        </span>
      </div>
    </div>
  )
}
