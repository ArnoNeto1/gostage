import { Headphones, Square, TriangleExclamationPoint } from 'lucide-react'
import { useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { PREVIEW_PREFIX, playRegion, previewOptionId } from '../../audio/decisions'
import type { PreviewPart } from '../../audio/types'
import type { Cue } from '../../domain/types'
import { formatDuration } from '../../lib/time'
import { usePlaybackStore } from '../../store/playbackStore'
import { TextButton } from '../common/buttons'
import { TimeInput } from '../common/TimeInput'
import type { WaveformStatus } from './useWaveformStatus'
import { vampEdgeWarning, type VampSection } from './vampSection'
import { VampMarkers } from './VampMarkers'
import { WaveformView, type Trim } from './WaveformView'

/** Repetir trecho ligado (só faixas do roteiro): o trecho, os tempos fortes para o encaixe e a gravação. */
export interface TrimVamp extends VampSection {
  /** Tempos fortes analisados (s, no arquivo); `null` = sem análise. */
  downbeats: ArrayLike<number> | null
  onChange(patch: Partial<VampSection>): void
  /** As batidas do áudio ainda estão sendo analisadas: "Analisando as batidas…" ao lado de "Ouvir a volta". */
  analyzing?: boolean
}

interface TrimSectionProps {
  /** Faixa ou efeito sendo editado: a prévia dele toca com o id `preview:<id>`. */
  target: { id: string; assetId: string | null; trimIn: number; trimOut: number | null }
  /** Duração do arquivo (s); 0 = desconhecida. */
  duration: number
  waveform: WaveformStatus
  /** Cue que a prévia toca: a própria faixa, ou a montada do efeito. */
  previewSource: Cue
  /** Posição (s) do que toca agora (prévia, faixa ou efeito), para o cursor e o "Marcar aqui"; `null` = parado. */
  readPosition(): number | null
  onChange(patch: Partial<Trim>): void
  /** Efeitos: tempos com décimos (duram poucos segundos). */
  short?: boolean
  /** Repetir trecho ligado: os marcadores na onda, "Ouvir a volta" e o aviso do trecho colado no começo. */
  vamp?: TrimVamp
}

/** Tempo com décimos (efeitos); desconhecido = `--:--`. */
const shortTime = (seconds: number): string =>
  Number.isFinite(seconds) && seconds > 0 ? formatDuration(seconds, { tenths: true }) : '--:--'
const longTime = (seconds: number): string => (Number.isFinite(seconds) ? formatDuration(seconds) : '--:--')

/**
 * "Trecho que toca" (editor de faixa e de efeito): forma de onda com as alças Começo e Fim, os
 * campos de tempo, "Marcar aqui" e a prévia. Arrastar uma alça só mexe no estado local (os campos
 * acompanham) e grava ao soltar.
 */
export function TrimSection({ target, duration, waveform, previewSource, readPosition, onChange, short = false, vamp }: TrimSectionProps) {
  const engine = AudioEngine.get()
  const previewId = `${PREVIEW_PREFIX}${target.id}`
  const ready = usePlaybackStore((s) => s.engine.ready)
  const audible = usePlaybackStore(
    (s) =>
      (s.engine.padVoices[target.id] ?? 0) > 0 ||
      s.engine.channels.some((ch) => ch.cueId === target.id || ch.cueId === previewId),
  )
  const previewing = usePlaybackStore((s) => s.engine.channels.some((ch) => ch.cueId === previewId))
  const [draft, setDraft] = useState<Trim | null>(null)
  const trim = draft ?? { trimIn: target.trimIn, trimOut: target.trimOut }
  const timeline = duration > 0 ? duration : waveform.kind === 'ready' ? waveform.waveform.duration : 0
  const region = playRegion(timeline, trim.trimIn, trim.trimOut)
  const canPreview = ready && target.assetId !== null
  const time = short ? shortTime : longTime
  const message =
    waveform.kind === 'waiting' ? waveform.message : waveform.kind === 'ready' && waveform.silent ? 'Arquivo em silêncio' : null
  const edge = vamp ? vampEdgeWarning(vamp.vampStart) : null
  const overlay = vamp
    ? (width: number) => (
        <VampMarkers
          duration={timeline}
          width={width}
          region={region}
          section={{ vampStart: vamp.vampStart, vampEnd: vamp.vampEnd }}
          downbeats={vamp.downbeats}
          onCommit={vamp.onChange}
        />
      )
    : undefined

  const play = (part: PreviewPart): void => void engine.previewCue(previewSource, part)

  const markHere = (field: 'in' | 'out'): void => {
    const position = readPosition()
    if (position === null) return
    const rounded = Math.round(position * 10) / 10
    onChange(field === 'in' ? { trimIn: rounded } : { trimOut: rounded })
  }

  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-dim">Trecho que toca</legend>
      {waveform.kind !== 'none' && (
        <WaveformView
          waveform={waveform.kind === 'ready' ? waveform.waveform : null}
          duration={timeline}
          trim={trim}
          onDraft={setDraft}
          onCommit={onChange}
          onPlayFrom={canPreview ? (seconds) => play(seconds) : null}
          readPosition={readPosition}
          message={message}
          overlay={overlay}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <span className="flex items-center gap-2">
          <span className="text-sm text-dim">Começo</span>
          <TimeInput ariaLabel="Começo do trecho" value={trim.trimIn} onCommit={(v) => onChange({ trimIn: v ?? 0 })} />
          <TextButton disabled={!audible} title="Usa o ponto que está tocando agora" onClick={() => markHere('in')}>
            Marcar aqui
          </TextButton>
        </span>
        <span className="flex items-center gap-2">
          <span className="text-sm text-dim">Fim</span>
          <TimeInput ariaLabel="Fim do trecho" value={trim.trimOut} placeholder="até o fim" onCommit={(v) => onChange({ trimOut: v })} />
          <TextButton disabled={!audible} title="Usa o ponto que está tocando agora" onClick={() => markHere('out')}>
            Marcar aqui
          </TextButton>
        </span>
      </div>
      <p className="text-xs text-faint">
        Toca {time(region.length)} de {time(timeline)}. Arraste as alças (ou use as setas) ou digite em minutos e segundos,
        como {short ? '0:02,5' : '1:23,5'}. Clique na onda para ouvir a partir daquele ponto.
      </p>
      {edge && (
        <p role="status" className="flex items-start gap-1.5 text-xs font-semibold text-warn">
          <TriangleExclamationPoint size={14} className="mt-px shrink-0" aria-hidden />
          {edge}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <TextButton disabled={!canPreview} icon={<Headphones size={15} aria-hidden />} onClick={() => play('start')}>
          Ouvir o começo
        </TextButton>
        <TextButton disabled={!canPreview} icon={<Headphones size={15} aria-hidden />} onClick={() => play('end')}>
          Ouvir o final
        </TextButton>
        {vamp && (
          <TextButton disabled={!canPreview} icon={<Headphones size={15} aria-hidden />} onClick={() => play('turn')}>
            Ouvir a volta
          </TextButton>
        )}
        {vamp?.analyzing && (
          <span role="status" className="self-center text-xs text-faint">
            Analisando as batidas…
          </span>
        )}
        {previewing && (
          <TextButton tone="stop" icon={<Square size={13} fill="currentColor" aria-hidden />} onClick={() => engine.stopPreview()}>
            Parar prévia
          </TextButton>
        )}
      </div>
      <PreviewNote />
    </fieldset>
  )
}

/** Onde a prévia sai: caixas do evento, fone do operador ou lugar nenhum (fone desconectado). */
export function PreviewNote() {
  const preview = usePlaybackStore((s) => s.engine.preview)
  const output = usePlaybackStore((s) => s.engine.output)
  if (preview.route === 'main') return <p className="text-xs text-warn/90">A prévia sai nas mesmas caixas do evento.</p>
  if (preview.route === 'unavailable') {
    return (
      <p role="status" className="flex items-start gap-1.5 text-xs font-semibold text-warn">
        <TriangleExclamationPoint size={14} className="mt-px shrink-0" aria-hidden />
        {output.supported
          ? 'Fone da prévia desconectado: a prévia não toca até ele voltar (ou troque em Ajustes de áudio).'
          : 'Este navegador não toca a prévia no fone: troque em Ajustes de áudio.'}
      </p>
    )
  }
  const label = output.devices.find((d) => previewOptionId(d.deviceId) === preview.deviceId)?.label
  return (
    <p className="flex items-center gap-1.5 text-xs text-dim">
      <Headphones size={14} className="shrink-0" aria-hidden />
      {label ? `A prévia sai no fone: ${label}` : 'A prévia sai no fone escolhido em Ajustes de áudio.'}
    </p>
  )
}
