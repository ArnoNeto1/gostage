import { useState } from 'react'
import { formatDuration, parseTime } from '../../lib/time'

interface TimeInputProps {
  value: number | null
  onCommit: (seconds: number | null) => void
  ariaLabel: string
  placeholder?: string
}

/** Tempo `m:ss.d`. Confirma no Enter ou ao sair do campo; vazio = `null`; texto inválido volta ao valor anterior. */
export function TimeInput({ value, onCommit, ariaLabel, placeholder }: TimeInputProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = value === null ? '' : formatDuration(value, { tenths: true })

  const commit = (): void => {
    if (draft === null) return
    const text = draft.trim()
    setDraft(null)
    if (text === '') {
      onCommit(null)
      return
    }
    const parsed = parseTime(text)
    if (parsed !== null) onCommit(parsed)
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft ?? shown}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape' && !event.shiftKey) setDraft(null)
      }}
      className="w-24 rounded-md border border-line bg-base px-2 py-1.5 font-mono text-[1rem] tabular-nums text-ink placeholder:text-faint focus:border-select"
    />
  )
}
