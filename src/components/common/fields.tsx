import { AudioLines, TriangleExclamationPoint, Upload } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { PAD_LONG_WARNING_SECONDS } from '../../audio/constants'
import { AUDIO_ACCEPT_ATTR, isVideoFile } from '../../domain/validation'
import { formatDuration } from '../../lib/time'
import { VIDEO_PROGRESS } from '../../services/videoAudio'
import { useProjectStore } from '../../store/projectStore'
import { TextButton } from './buttons'

// Campos de formulário compartilhados pelos editores de cue e de pad.

export const textInputClass =
  'w-full rounded-md border border-line bg-base px-3 py-2 text-ink placeholder:text-faint focus:border-select'

export const formatSeconds = (value: number): string =>
  `${value.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-dim">{label}</span>
      {children}
      {hint && <span className="text-xs text-faint">{hint}</span>}
    </label>
  )
}

interface SliderFieldProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
  hint?: string
}

export function SliderField({ label, value, min, max, step, format, onChange, hint }: SliderFieldProps) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between text-sm">
        <span className="font-semibold text-dim">{label}</span>
        <span className="font-mono tabular-nums">{format(value)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      {hint && <span className="text-xs text-faint">{hint}</span>}
    </label>
  )
}

interface SwitchFieldProps {
  label: string
  description: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

export function SwitchField({ label, description, checked, onChange, disabled }: SwitchFieldProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex items-center justify-between gap-3 rounded-lg border border-line p-2.5 text-left hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-line"
    >
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        <span className="block text-xs text-dim">{description}</span>
      </span>
      <span aria-hidden className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? 'bg-go' : 'bg-line-strong'}`}>
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${checked ? 'translate-x-5' : 'translate-x-0.5'}`}
        />
      </span>
    </button>
  )
}

export interface ChoiceOption<T extends string> {
  value: T
  title: string
  description: string
  icon?: ReactNode
}

/** Escolha única em cartões (rádio), com título e uma linha de explicação. */
export function ChoiceCards<T extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string
  value: T
  options: ReadonlyArray<ChoiceOption<T>>
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-semibold text-dim">{legend}</legend>
      <div role="radiogroup" aria-label={legend} className="flex flex-col gap-1.5">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            onClick={() => onChange(option.value)}
            className={`flex items-start gap-3 rounded-lg border p-2.5 text-left transition-colors ${
              value === option.value ? 'border-select bg-select/10' : 'border-line hover:border-line-strong'
            }`}
          >
            {option.icon && <span className="mt-0.5 text-dim">{option.icon}</span>}
            <span>
              <span className="block text-sm font-semibold">{option.title}</span>
              <span className="block text-xs text-dim">{option.description}</span>
            </span>
          </button>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * Arquivo de áudio atual + botão para escolher outro. `warnLong` avisa sobre áudio longo (pads ficam
 * na RAM); `extra` vem ao lado do botão (a biblioteca de efeitos, no editor do efeito) e sabe se um
 * arquivo está sendo importado, para esperar junto com o botão.
 */
export function AudioFileField({
  assetId,
  onFile,
  warnLong = false,
  extra,
}: {
  assetId: string | null
  onFile: (file: File) => Promise<unknown>
  warnLong?: boolean
  extra?: (importing: boolean) => ReactNode
}) {
  const asset = useProjectStore((s) => (assetId ? s.assets[assetId] : undefined))
  const inputRef = useRef<HTMLInputElement>(null)
  /** O que o botão diz enquanto importa; `null` = livre. */
  const [busy, setBusy] = useState<string | null>(null)
  const long = warnLong && asset !== undefined && asset.duration > PAD_LONG_WARNING_SECONDS
  const megabytes = asset ? Math.round((asset.duration * 48000 * 2 * 4) / 1048576) : 0

  const choose = async (file: File): Promise<void> => {
    // De um vídeo só o som entra, e extrair demora: o botão diz o que está acontecendo.
    setBusy(isVideoFile(file) ? VIDEO_PROGRESS : 'Importando')
    try {
      await onFile(file)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-dim">Arquivo de áudio</span>
      <div className="flex items-center gap-3 rounded-md border border-line bg-base px-3 py-2">
        <AudioLines size={18} className="shrink-0 text-faint" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{asset ? asset.name : 'Nenhum arquivo'}</p>
          {asset && (
            <p className="flex gap-3 font-mono text-xs tabular-nums text-faint">
              <span>{formatDuration(asset.duration)}</span>
              <span>{(asset.size / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB</span>
            </p>
          )}
        </div>
        <TextButton onClick={() => inputRef.current?.click()} disabled={busy !== null} icon={<Upload size={15} aria-hidden />}>
          {busy ?? (asset ? 'Trocar' : 'Escolher')}
        </TextButton>
        {extra?.(busy !== null)}
        <input
          ref={inputRef}
          type="file"
          accept={AUDIO_ACCEPT_ATTR}
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void choose(file)
          }}
        />
      </div>
      {long && (
        <p className="flex items-start gap-1.5 text-xs text-warn">
          <TriangleExclamationPoint size={14} className="mt-px shrink-0" aria-hidden />
          Áudio longo para um efeito: ocupa cerca de {megabytes} MB de memória. Para trilhas, prefira o roteiro.
        </p>
      )}
    </div>
  )
}
