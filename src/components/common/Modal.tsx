import { X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'

interface ModalProps {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /** 'xl' cabe uma folha A4 em tamanho real (roteiro para imprimir). */
  size?: 'md' | 'lg' | 'xl'
  /** O corpo rola por dentro e o rodapé fica sempre à vista (janela comprida, como a checagem antes do evento). */
  scrollBody?: boolean
}

const WIDTH: Record<NonNullable<ModalProps['size']>, string> = { md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-4xl' }

/** Diálogo modal: Esc ou clique fora fecha; o foco entra ao abrir e volta ao fechar. */
export function Modal({ title, onClose, children, footer, size = 'lg', scrollBody = false }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useLayoutEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panelRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      // Shift+Esc é o PANIC (atalho global) — não fecha o modal.
      if (event.key === 'Escape' && !event.shiftKey) closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [])

  return (
    <div
      className={`fixed inset-0 z-40 flex items-start justify-center bg-base/80 p-4 sm:p-8 ${
        scrollBody ? 'overflow-hidden' : 'overflow-y-auto'
      }`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeRef.current()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${WIDTH[size]} rounded-xl border border-line-strong bg-panel shadow-2xl shadow-black/50 outline-none ${
          scrollBody ? 'flex max-h-full flex-col' : ''
        }`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-3">
          <h2 className="font-display text-2xl font-semibold">{title}</h2>
          <button
            type="button"
            onClick={() => closeRef.current()}
            aria-label="Fechar"
            className="rounded-md p-1.5 text-dim hover:bg-panel-2 hover:text-ink"
          >
            <X size={20} />
          </button>
        </div>
        <div className={`px-5 py-4 ${scrollBody ? 'min-h-0 flex-1 overflow-y-auto' : ''}`}>{children}</div>
        {footer && <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  )
}
