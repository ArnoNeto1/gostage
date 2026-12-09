import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Check, Copy, GripVertical, ImageIcon, Images, Layers, Pencil, Play, Timer, Trash, Volume1, type LucideIcon } from 'lucide-react'
import { memo, type MouseEvent } from 'react'
import { cancelWait, playStepNow, selectCue } from '../../app/controller'
import { cuesOf } from '../../domain/lists'
import { lineNumber, stepLineText } from '../../domain/steps'
import type { Cue, CueStep, StepKind } from '../../domain/types'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useStepStore, waitWith } from '../../store/stepStore'
import { useUiStore } from '../../store/uiStore'
import { ConfirmButton, IconButton, TextButton } from '../common/buttons'
import { MoveToListMenu } from './MoveToListMenu'
import { WaitLine, WaitTarget } from './WaitText'

const KIND_LOOK: Record<StepKind, { Icon: LucideIcon; text: string; bg: string }> = {
  volume: { Icon: Volume1, text: 'text-select', bg: 'bg-select' },
  wait: { Icon: Timer, text: 'text-warn', bg: 'bg-warn' },
  group: { Icon: Layers, text: 'text-vamp', bg: 'bg-vamp' },
  // Telão: a linha ainda não faz nada ao tocar (Tarefa 6); o editor vem na Tarefa 10.
  photo: { Icon: ImageIcon, text: 'text-go', bg: 'bg-go' },
  slideshow: { Icon: Images, text: 'text-go', bg: 'bg-go' },
}

/** Controles dentro da linha não selecionam a linha (isso mudaria o alvo do TOCAR). */
const keepRow = (event: MouseEvent): void => event.stopPropagation()

interface StepRowProps {
  cue: Cue & { step: CueStep }
  index: number
  selected: boolean
  /** A linha está dentro de um Tocar juntas: recuo e barra do grupo. */
  inGroup: boolean
}

/** Linha de passo (Volume, Esperar, Tocar juntas): mais baixa que a da música, sem caixinha de marcar. */
export const StepRow = memo(function StepRow({ cue, index, selected, inGroup }: StepRowProps) {
  const sortable = useSortable({ id: cue.id })
  const played = usePlaybackStore((s) => s.played[cue.id] !== undefined)
  // O texto é uma string no store: a linha só re-renderiza quando ele muda.
  const text = useProjectStore((s) => stepLineText(cue, s.project ? cuesOf(s.project, cue.listId) : []))
  const waiting = useStepStore((s) => waitWith(s.waits, cue.id) !== null)
  const look = KIND_LOOK[cue.step.kind]
  const runnable = cue.step.kind !== 'wait'

  return (
    <li
      ref={sortable.setNodeRef}
      data-cue-id={cue.id}
      aria-current={selected ? 'step' : undefined}
      style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
      onClick={() => selectCue(cue.id)}
      onDoubleClick={() => useUiStore.getState().openEditor(cue.id)}
      className={`group relative flex shrink-0 overflow-hidden rounded-lg border ${
        waiting ? 'border-warn' : selected ? 'border-select' : 'border-line'
      } ${selected ? 'bg-select/10' : 'bg-panel-2'} ${inGroup ? 'ml-5' : ''} ${
        sortable.isDragging ? 'z-10 opacity-90 shadow-2xl shadow-black/60' : ''
      }`}
    >
      <span aria-hidden className={`w-1.5 shrink-0 ${inGroup ? 'bg-vamp' : look.bg}`} />
      <div className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-3 pl-1.5">
        <button
          type="button"
          ref={sortable.setActivatorNodeRef}
          {...sortable.attributes}
          {...sortable.listeners}
          onClick={keepRow}
          aria-label={`Arrastar o passo ${lineNumber(index)} para outra posição`}
          className="cursor-grab touch-none rounded p-0.5 text-faint hover:text-ink active:cursor-grabbing"
        >
          <GripVertical size={18} aria-hidden />
        </button>
        <span className="w-9 shrink-0 text-center font-mono text-lg font-bold tabular-nums text-dim">{lineNumber(index)}</span>
        <look.Icon size={20} className={`shrink-0 ${look.text}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-xl font-semibold leading-tight">{text}</p>
          <WaitTarget cueId={cue.id} className="block truncate text-sm font-semibold leading-tight text-warn" />
          {cue.note && <p className="truncate text-sm leading-snug text-[#f2d9a8]">{cue.note}</p>}
        </div>
        <StepActions cue={cue} runnable={runnable} waiting={waiting} selected={selected} />
        <div className="flex w-[8.5rem] shrink-0 flex-col items-end text-sm font-semibold">
          {waiting ? (
            <WaitLine cueId={cue.id} className="text-right leading-tight text-warn" />
          ) : played ? (
            <span className="flex items-center gap-1 text-go/70">
              <Check size={14} aria-hidden />
              Feito
            </span>
          ) : selected ? (
            <span className="text-select">Próxima</span>
          ) : null}
        </div>
      </div>
    </li>
  )
})

/** ▶ (só Volume e Tocar juntas), editar, duplicar, excluir; na espera pendente, Cancelar. */
function StepActions({ cue, runnable, waiting, selected }: { cue: Cue; runnable: boolean; waiting: boolean; selected: boolean }) {
  const store = useProjectStore.getState
  return (
    <div
      onClick={keepRow}
      onDoubleClick={keepRow}
      className={`flex shrink-0 items-center gap-1 transition-opacity ${
        selected || waiting ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      }`}
    >
      {waiting && (
        <TextButton tone="warn" onClick={() => cancelWait(cue.listId)}>
          Cancelar
        </TextButton>
      )}
      {runnable && (
        <IconButton label="Executar agora, fora da sequência" tone="go" onClick={() => playStepNow(cue.id)}>
          <Play size={16} aria-hidden />
        </IconButton>
      )}
      <IconButton label="Editar passo" onClick={() => useUiStore.getState().openEditor(cue.id)}>
        <Pencil size={16} aria-hidden />
      </IconButton>
      <IconButton label="Duplicar passo" onClick={() => store().duplicateCue(cue.id)}>
        <Copy size={16} aria-hidden />
      </IconButton>
      <MoveToListMenu cue={cue} />
      <ConfirmButton
        iconOnly
        icon={<Trash size={15} aria-hidden />}
        label="Excluir passo"
        confirmLabel="Excluir?"
        onConfirm={() => store().removeCue(cue.id)}
      />
    </div>
  )
}
