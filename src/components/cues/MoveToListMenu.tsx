import { FolderInput } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Cue } from '../../domain/types'
import { useProjectStore } from '../../store/projectStore'
import { IconButton } from '../common/buttons'
import { listTabName } from './listText'

/**
 * "Mover para outra lista": o ícone da linha abre o menu com as outras listas; a linha vai para o fim da
 * escolhida (o som que toca não muda). Só aparece com mais de uma lista. O menu sai por um portal, solto na
 * janela: a linha corta o que passa da borda.
 */
export function MoveToListMenu({ cue }: { cue: Cue }) {
  const lists = useProjectStore((s) => s.project?.lists)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!at) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      // Clicar no ícone com o menu aberto fecha (quem trata é o clique do ícone).
      if (!rootRef.current?.contains(target) && !anchorRef.current?.contains(target)) setAt(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.shiftKey) return
      // Só fecha o menu: o Esc não chega aos atalhos nem à janela por baixo.
      event.preventDefault()
      event.stopPropagation()
      setAt(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [at])

  if (!lists || lists.length < 2) return null
  const others = lists.filter((l) => l.id !== cue.listId)

  return (
    <>
      <span ref={anchorRef} className="flex">
        <IconButton
          label="Mover para outra lista"
          onClick={() => {
            const box = anchorRef.current?.getBoundingClientRect()
            setAt(at || !box ? null : { x: box.right, y: box.bottom + 4 })
          }}
        >
          <FolderInput size={16} aria-hidden />
        </IconButton>
      </span>
      {at &&
        createPortal(
          <div
            ref={rootRef}
            role="menu"
            aria-label="Mover para a lista"
            style={{ left: Math.max(8, at.x - 224), top: at.y }}
            className="fixed z-40 flex max-h-80 w-56 flex-col gap-0.5 overflow-y-auto rounded-lg border border-line-strong bg-panel p-1 shadow-2xl shadow-black/60"
          >
            <p className="px-3 py-1 text-xs font-semibold text-dim">Mover para o fim de…</p>
            {others.map((list) => (
              <button
                key={list.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setAt(null)
                  useProjectStore.getState().moveCueToList(cue.id, list.id)
                }}
                className="truncate rounded-md px-3 py-2 text-left text-sm font-semibold hover:bg-panel-2"
              >
                {listTabName(list.name)}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
