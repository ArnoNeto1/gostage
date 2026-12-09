import { ListPlus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { isDesktopApp } from '../../app/desktopBridge'
import { STEP_NAMES, createStepCue } from '../../domain/steps'
import type { StepKind } from '../../domain/types'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'

const ITEMS: ReadonlyArray<{ kind: StepKind; description: string }> = [
  { kind: 'volume', description: 'Abaixar ou subir as músicas' },
  { kind: 'wait', description: 'Tocar a linha de baixo sozinha depois de um tempo' },
  { kind: 'group', description: 'Disparar as linhas de baixo no mesmo instante' },
  { kind: 'photo', description: 'Mostrar uma foto no telão' },
  { kind: 'slideshow', description: 'Passar várias fotos no telão, uma depois da outra' },
]

/** Foto e Sequência só existem no app do Windows (o telão). */
const SCREEN_KINDS: readonly StepKind[] = ['photo', 'slideshow']

/** O passo entra logo abaixo da linha selecionada (ou no fim da lista aberta); a seleção não muda e o editor abre. */
function addStep(kind: StepKind): void {
  const { project } = useProjectStore.getState()
  if (!project) return
  const selectedId = useUiStore.getState().selectedCueId
  const selected = selectedId === null ? -1 : project.cues.findIndex((c) => c.id === selectedId)
  const listId = useUiStore.getState().activeListId
  const cue = useProjectStore.getState().addCue({ ...createStepCue(kind), listId }, selected < 0 ? undefined : selected + 1)
  if (cue) useUiStore.getState().openEditor(cue.id)
}

/** Botão "Adicionar passo" do cabeçalho do roteiro, com o menu dos três tipos. */
export function StepAddMenu() {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  // Fecha com Esc e com clique fora.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.shiftKey) return
      // Só fecha o menu: o Esc não chega aos atalhos nem à janela por baixo.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <TextButton
        icon={<ListPlus size={16} aria-hidden />}
        compactBelow="2xl"
        title="Adicionar passo: volume, espera, tocar juntas ou fotos no telão"
        onClick={() => setOpen((v) => !v)}
      >
        Adicionar passo
      </TextButton>
      {open && (
        <div
          role="menu"
          aria-label="Adicionar passo"
          className="absolute right-0 z-30 mt-1 flex w-72 flex-col gap-0.5 rounded-lg border border-line-strong bg-panel p-1 shadow-2xl shadow-black/60"
        >
          {ITEMS.filter(({ kind }) => isDesktopApp() || !SCREEN_KINDS.includes(kind)).map(({ kind, description }) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                addStep(kind)
              }}
              className="rounded-md px-3 py-2 text-left hover:bg-panel-2"
            >
              <span className="block text-sm font-semibold">{STEP_NAMES[kind]}</span>
              <span className="block text-xs text-dim">{description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
