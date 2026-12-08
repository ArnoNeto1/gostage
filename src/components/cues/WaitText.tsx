import { useRef } from 'react'
import { useFrame } from '../../hooks/useFrame'
import { useStepStore, waitFor, waitWith, type PendingWaitView } from '../../store/stepStore'
import { waitLineText, waitTargetText } from './liveText'

interface LiveProps {
  view: PendingWaitView
  text: (view: PendingWaitView, now: number) => string
  className?: string
}

/** O texto da espera, escrito direto no DOM a cada frame (sem re-render por frame). */
function LiveText({ view, text, className }: LiveProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const last = useRef('')
  useFrame((now) => {
    const next = text(view, now)
    if (next === last.current || !ref.current) return
    last.current = next
    ref.current.textContent = next
  })
  return <span ref={ref} className={className} />
}

/** Nas Esperar da espera pendente: "Esperando: faltam N s" / "Espera «nome» acabar". */
export function WaitLine({ cueId, className }: { cueId: string; className?: string }) {
  const view = useStepStore((s) => waitWith(s.waits, cueId))
  return view ? <LiveText view={view} text={waitLineText} className={className} /> : null
}

/**
 * Na linha que toca sozinha e no TOCAR: "Toca sozinha em N s". No TOCAR (`listId`, sem `cueId`), a espera da
 * lista da aba aberta.
 */
export function WaitTarget({ cueId, listId, className }: { cueId?: string; listId?: string; className?: string }) {
  const view = useStepStore((s) => (cueId !== undefined ? waitFor(s.waits, cueId) : listId !== undefined ? (s.waits[listId] ?? null) : null))
  return view ? <LiveText view={view} text={waitTargetText} className={className} /> : null
}
