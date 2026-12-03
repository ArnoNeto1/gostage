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

/** Janelas abertas, da mais antiga à de cima (a biblioteca abre por cima do editor do efeito). */
const openModals: object[] = []

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Camadas que ficam por cima das janelas, marcadas com `data-top-layer`: os avisos, o "Retomar o
 * áudio" e o painel da separação. Vêm depois das janelas na página.
 */
const TOP_LAYER = '[data-top-layer]'

/**
 * O Tab anda pela janela de cima e pelas camadas por cima dela: no último elemento volta ao primeiro,
 * Shift+Tab no primeiro vai ao último. Foco perdido (o elemento focado sumiu ou ficou desabilitado e
 * o foco caiu no body) ou atrás do véu conta como dentro: vai para o primeiro elemento da janela (o
 * último, com Shift), e nunca para os efeitos atrás dela, que tocariam com Enter.
 */
function keepFocusInside(panel: HTMLElement, event: KeyboardEvent): void {
  const active = document.activeElement
  const reachable = (el: Element): boolean => panel.contains(el) || el.closest(TOP_LAYER) !== null
  const items = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => reachable(el) && el.tabIndex >= 0 && (el.offsetParent !== null || el === active),
  )
  const own = items.filter((el) => panel.contains(el))
  if (own.length === 0) return
  if (!(active instanceof Element) || active === document.body || !reachable(active)) {
    event.preventDefault()
    ;(event.shiftKey ? own[own.length - 1] : own[0]).focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  if (event.shiftKey && (active === first || active === panel)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * Diálogo modal: Esc ou clique fora fecha; o foco entra ao abrir, fica nela (e nas camadas por cima)
 * com Tab e volta ao fechar. Com uma janela sobre a outra, Esc e Tab valem só para a de cima.
 */
export function Modal({ title, onClose, children, footer, size = 'lg', scrollBody = false }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useLayoutEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    const token = {}
    openModals.push(token)
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panelRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (openModals.at(-1) !== token) return
      // Shift+Esc é o PANIC (atalho global) — não fecha o modal.
      if (event.key === 'Escape' && !event.shiftKey) closeRef.current()
      else if (event.key === 'Tab' && panelRef.current) keepFocusInside(panelRef.current, event)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      openModals.splice(openModals.indexOf(token), 1)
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
