import { CircleCheck, TriangleExclamationPoint, X } from 'lucide-react'
import { useEffect } from 'react'
import { useUiStore, type Toast } from '../store/uiStore'

const AUTO_DISMISS_MS = 6000

/** Avisos do sistema. Erros (e avisos marcados para ficar) ficam até o operador dispensar; o resto some sozinho. */
export function Toasts() {
  const toasts = useUiStore((s) => s.toasts)
  return (
    <div aria-live="polite" data-top-layer className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[400px] max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  )
}

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useUiStore((s) => s.dismissToast)
  useEffect(() => {
    if (toast.level === 'error' || toast.sticky) return
    const id = window.setTimeout(() => dismiss(toast.id), AUTO_DISMISS_MS)
    return () => window.clearTimeout(id)
  }, [toast, dismiss])

  const tone =
    toast.level === 'error'
      ? 'border-stop/70 bg-[#2a1215] text-ink'
      : toast.level === 'warning'
        ? 'border-warn/60 bg-[#2a2012] text-ink'
        : 'border-line-strong bg-panel-2 text-ink'

  return (
    <div role={toast.level === 'error' ? 'alert' : 'status'} className={`pointer-events-auto flex items-start gap-3 rounded-lg border p-3 shadow-xl shadow-black/40 ${tone}`}>
      {toast.level === 'info' ? (
        <CircleCheck size={18} className="mt-0.5 shrink-0 text-go" aria-hidden />
      ) : (
        <TriangleExclamationPoint size={18} className={`mt-0.5 shrink-0 ${toast.level === 'error' ? 'text-stop' : 'text-warn'}`} aria-hidden />
      )}
      <p className="flex-1 text-sm leading-snug">{toast.message}</p>
      <button
        type="button"
        aria-label="Fechar aviso"
        onClick={() => dismiss(toast.id)}
        className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-panel px-3 text-sm font-semibold text-ink transition-colors hover:border-line-strong"
      >
        <X size={16} aria-hidden />
        Fechar
      </button>
    </div>
  )
}
