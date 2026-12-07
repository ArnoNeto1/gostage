/**
 * As teclas de um atalho desenhadas como teclas ("Shift" "Esc"). '…' (sequência) e '—' (efeito sem tecla)
 * ficam em texto apagado; `null` = a ação está sem tecla.
 */
export function KeyCaps({ parts }: { parts: readonly string[] | null }) {
  if (parts === null) return <span className="text-sm font-semibold text-faint">sem tecla</span>
  return (
    <span className="flex flex-wrap items-center gap-1">
      {parts.map((part, index) =>
        part === '…' || part === '—' ? (
          <span key={index} className="text-faint">
            {part}
          </span>
        ) : (
          <kbd
            key={index}
            className="min-w-7 rounded-md border border-b-2 border-line-strong bg-panel-2 px-1.5 py-0.5 text-center font-mono text-sm font-semibold text-ink"
          >
            {part}
          </kbd>
        ),
      )}
    </span>
  )
}
