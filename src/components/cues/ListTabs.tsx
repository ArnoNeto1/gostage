import { MoreVertical, Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { setActiveList } from '../../app/controller'
import { MAX_LISTS, cuesOf } from '../../domain/lists'
import type { CueList } from '../../domain/types'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useStepStore } from '../../store/stepStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'
import { WaitTarget } from './WaitText'
import { deleteListQuestion, listTabName, listTabStatus, listTabTitle, playingListsSignature } from './listText'

const EMPTY_LISTS: CueList[] = []

/** Menu da aba: onde abrir (px da janela) e de qual lista. */
interface MenuAt {
  listId: string
  x: number
  y: number
}

/**
 * As abas das listas, acima do roteiro: uma por lista, com a aberta em destaque. "♪" = algo da lista toca;
 * "●" = há espera pendente nela. Menu (⋮ na aberta, botão direito em qualquer aba): renomear, mover, excluir.
 */
export function ListTabs() {
  const lists = useProjectStore((s) => s.project?.lists ?? EMPTY_LISTS)
  const cues = useProjectStore((s) => s.project?.cues)
  const activeId = useUiStore((s) => s.activeListId)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const listByCue = useMemo(() => new Map((cues ?? []).map((c) => [c.id, c.listId])), [cues])
  const playing = usePlaybackStore((s) => playingListsSignature(s.engine.channels, listByCue))
  const waiting = useStepStore((s) => Object.keys(s.waits).sort().join('|'))
  const playingIds = useMemo(() => new Set(playing === '' ? [] : playing.split('|')), [playing])
  const waitingIds = useMemo(() => new Set(waiting === '' ? [] : waiting.split('|')), [waiting])

  const full = lists.length >= MAX_LISTS
  const add = (): void => {
    const list = useProjectStore.getState().addList()
    if (list) setActiveList(list.id)
  }

  const menuList = menu ? lists.find((l) => l.id === menu.listId) : undefined
  const deletingList = deleting ? lists.find((l) => l.id === deleting) : undefined

  return (
    <div role="tablist" aria-label="Listas do roteiro" className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
      {lists.map((list) => (
        <Tab
          key={list.id}
          list={list}
          active={list.id === activeId}
          playing={playingIds.has(list.id)}
          waiting={waitingIds.has(list.id)}
          renaming={renaming === list.id}
          menuOpen={menu?.listId === list.id}
          onOpenMenu={(x, y) => setMenu({ listId: list.id, x, y })}
          onCloseMenu={() => setMenu(null)}
          onRenamed={() => setRenaming(null)}
        />
      ))}
      <TextButton
        icon={<Plus size={15} aria-hidden />}
        disabled={full}
        title={full ? `Até ${MAX_LISTS} listas` : 'Nova lista'}
        onClick={add}
      >
        Lista
      </TextButton>
      {menu && menuList && (
        <TabMenu
          at={menu}
          index={lists.indexOf(menuList)}
          count={lists.length}
          onClose={() => setMenu(null)}
          onRename={() => setRenaming(menuList.id)}
          onMove={(delta) => useProjectStore.getState().moveList(menuList.id, delta)}
          onDelete={() => setDeleting(menuList.id)}
        />
      )}
      {deletingList && <DeleteDialog list={deletingList} onClose={() => setDeleting(null)} />}
    </div>
  )
}

interface TabProps {
  list: CueList
  active: boolean
  /** Algo da lista toca (♪). */
  playing: boolean
  /** Há espera pendente nesta lista: a aba mostra a contagem, também com outra aba aberta. */
  waiting: boolean
  renaming: boolean
  /** O menu desta aba está aberto: o ⋮ fecha em vez de abrir de novo. */
  menuOpen: boolean
  onOpenMenu: (x: number, y: number) => void
  onCloseMenu: () => void
  onRenamed: () => void
}

function Tab({ list, active, playing, waiting, renaming, menuOpen, onOpenMenu, onCloseMenu, onRenamed }: TabProps) {
  const name = listTabName(list.name)
  const status = listTabStatus({ playing, waiting })
  return (
    <div
      onContextMenu={(event) => {
        event.preventDefault()
        onOpenMenu(event.clientX, event.clientY)
      }}
      className={`flex h-9 items-center rounded-md border text-sm font-semibold transition-colors ${
        active ? 'border-select bg-select/20 text-ink' : 'border-line bg-panel text-dim hover:border-line-strong hover:text-ink'
      }`}
    >
      {renaming ? (
        <RenameField list={list} onDone={onRenamed} />
      ) : (
        <button
          type="button"
          role="tab"
          aria-selected={active}
          aria-label={status ? `${name} (${status})` : name}
          title={listTabTitle(name, { playing, waiting })}
          onClick={() => setActiveList(list.id)}
          className="flex h-full max-w-[24rem] items-center gap-1.5 rounded-md px-3"
        >
          <span className="truncate">{name}</span>
          {status && (
            <span aria-hidden className="shrink-0 text-go">
              {status}
            </span>
          )}
          {waiting && <WaitTarget listId={list.id} className="shrink-0 text-xs font-semibold text-warn" />}
        </button>
      )}
      {active && !renaming && (
        <button
          type="button"
          aria-label={`Menu da lista ${name}`}
          aria-expanded={menuOpen}
          title="Renomear, mover ou excluir a lista"
          data-tab-menu-toggle
          onClick={(event) => {
            if (menuOpen) {
              onCloseMenu()
              return
            }
            const box = event.currentTarget.getBoundingClientRect()
            onOpenMenu(box.left, box.bottom + 4)
          }}
          className="mr-1 flex h-7 w-7 items-center justify-center rounded text-dim hover:bg-panel-2 hover:text-ink"
        >
          <MoreVertical size={16} aria-hidden />
        </button>
      )}
    </div>
  )
}

/** O nome da aba vira campo no lugar: Enter ou sair do campo grava; Esc deixa como estava. */
function RenameField({ list, onDone }: { list: CueList; onDone: () => void }) {
  const [draft, setDraft] = useState(list.name)
  const ref = useRef<HTMLInputElement>(null)
  const finished = useRef(false)

  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])

  const finish = (save: boolean): void => {
    if (finished.current) return
    finished.current = true
    if (save && draft !== list.name) useProjectStore.getState().renameList(list.id, draft)
    onDone()
  }
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Enter') finish(true)
    else if (event.key === 'Escape') {
      event.stopPropagation()
      finish(false)
    }
  }

  return (
    <input
      ref={ref}
      value={draft}
      maxLength={40}
      aria-label="Nome da lista"
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKey}
      onBlur={() => finish(true)}
      className="mx-1 h-7 w-40 rounded border border-line-strong bg-base px-2 text-sm font-semibold text-ink outline-none focus:border-select"
    />
  )
}

interface TabMenuProps {
  at: MenuAt
  index: number
  count: number
  onClose: () => void
  onRename: () => void
  onMove: (delta: number) => void
  onDelete: () => void
}

/** O menu da aba, solto na janela (não é cortado pela rolagem). Fecha com Esc e com clique fora. */
function TabMenu({ at, index, count, onClose, onRename, onMove, onDelete }: TabMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      // O ⋮ alterna sozinho (no clique): fechar aqui faria o clique reabrir o menu.
      if ((event.target as Element | null)?.closest?.('[data-tab-menu-toggle]')) return
      if (!rootRef.current?.contains(event.target as Node)) onClose()
    }
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.shiftKey) return
      // Só fecha o menu: o Esc não chega aos atalhos nem à janela por baixo.
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const item = (label: string, run: () => void, disabled = false): ReactNode => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        onClose()
        run()
      }}
      className="rounded-md px-3 py-2 text-left text-sm font-semibold hover:bg-panel-2 disabled:cursor-not-allowed disabled:opacity-35"
    >
      {label}
    </button>
  )

  return (
    <div
      ref={rootRef}
      role="menu"
      aria-label="Menu da lista"
      style={{ left: Math.max(8, Math.min(at.x, window.innerWidth - 220)), top: at.y }}
      className="fixed z-40 flex w-52 flex-col gap-0.5 rounded-lg border border-line-strong bg-panel p-1 shadow-2xl shadow-black/60"
    >
      {item('Renomear', onRename)}
      {item('Mover para a esquerda', () => onMove(-1), index === 0)}
      {item('Mover para a direita', () => onMove(1), index === count - 1)}
      {item('Excluir lista…', onDelete, count <= 1)}
    </div>
  )
}

/** Confirmação de excluir: leva as faixas da lista junto (entra no Desfazer). */
function DeleteDialog({ list, onClose }: { list: CueList; onClose: () => void }) {
  const count = useProjectStore((s) => (s.project ? cuesOf(s.project, list.id).length : 0))
  return (
    <Modal
      title="Excluir lista"
      size="md"
      onClose={onClose}
      footer={
        <>
          <TextButton onClick={onClose}>Cancelar</TextButton>
          <TextButton
            tone="stop"
            onClick={() => {
              onClose()
              useProjectStore.getState().removeList(list.id)
            }}
          >
            Excluir lista
          </TextButton>
        </>
      }
    >
      <p>{deleteListQuestion(list.name, count)}</p>
      <p className="mt-2 text-sm text-dim">O que está tocando dela segue até o fim. Dá para desfazer.</p>
    </Modal>
  )
}
