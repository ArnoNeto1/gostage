import { useEffect, useState, type ReactNode } from 'react'

export type Tone = 'neutral' | 'go' | 'warn' | 'stop' | 'select'

const TONE: Record<Tone, string> = {
  neutral: 'border-line bg-panel text-ink hover:border-line-strong',
  go: 'border-go/50 bg-go/10 text-go hover:bg-go/20',
  warn: 'border-warn/50 bg-warn/10 text-warn hover:bg-warn/20',
  stop: 'border-stop/50 bg-stop/10 text-stop hover:bg-stop/20',
  select: 'border-select/70 bg-select/20 text-ink hover:bg-select/30',
}

const DISABLED = 'disabled:cursor-not-allowed disabled:opacity-35'

interface IconButtonProps {
  label: string
  onClick: () => void
  children: ReactNode
  tone?: Tone
  /** Botão de liga/desliga: `true`/`false` vira aria-pressed. */
  active?: boolean
  disabled?: boolean
}

export function IconButton({ label, onClick, children, tone = 'neutral', active, disabled }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-9 w-9 items-center justify-center rounded-md border transition-colors ${DISABLED} ${
        active ? TONE.select : TONE[tone]
      }`}
    >
      {children}
    </button>
  )
}

interface TextButtonProps {
  onClick: () => void
  children: ReactNode
  tone?: Tone
  icon?: ReactNode
  disabled?: boolean
  title?: string
}

export function TextButton({ onClick, children, tone = 'neutral', icon, disabled, title }: TextButtonProps) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm font-semibold transition-colors ${DISABLED} ${TONE[tone]}`}
    >
      {icon}
      {children}
    </button>
  )
}

interface ConfirmButtonProps {
  label: string
  confirmLabel: string
  onConfirm: () => void
  icon?: ReactNode
  /** Só o ícone até ser armado (o rótulo vira dica). */
  iconOnly?: boolean
  disabled?: boolean
}

/** Ação destrutiva em dois toques: o primeiro arma (3 s), o segundo confirma. */
export function ConfirmButton({ label, confirmLabel, onConfirm, icon, iconOnly, disabled }: ConfirmButtonProps) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const id = window.setTimeout(() => setArmed(false), 3000)
    return () => window.clearTimeout(id)
  }, [armed])
  const compact = iconOnly && !armed
  return (
    <button
      type="button"
      aria-label={armed ? confirmLabel : label}
      title={armed ? confirmLabel : label}
      disabled={disabled}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
      className={`flex h-9 items-center justify-center gap-1.5 rounded-md border text-sm font-semibold transition-colors ${DISABLED} ${
        compact ? 'w-9' : 'px-3'
      } ${armed ? 'border-stop bg-stop text-white' : TONE.neutral}`}
    >
      {icon}
      {!compact && (armed ? confirmLabel : label)}
    </button>
  )
}
