import { Play, X } from 'lucide-react'
import { useMemo } from 'react'
import { playMarked } from '../../app/controller'
import { cuesOf } from '../../domain/lists'
import { isStep } from '../../domain/steps'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { IconButton, TONE } from '../common/buttons'

const HINT = 'Marque as caixinhas de duas ou mais faixas para tocar juntas'

/** A linha de baixo do botão: quantas estão marcadas, ou o que falta para tocar juntas. */
function markedStatus(count: number): string {
  if (count === 0) return 'Marque 2 ou mais'
  return count === 1 ? '1 marcada' : `${count} marcadas`
}

/**
 * "Tocar juntas" (ex.: música e locução na entrada dos formandos), ao lado do TOCAR, na fileira de cima. O lugar fica
 * sempre reservado (com duas ou mais faixas no roteiro) e os textos não quebram: nada se mexe ao marcar ou desmarcar.
 * Sem marcas, o botão diz o que fazer.
 */
export function MarkedBar() {
  const marked = useUiStore((s) => s.markedCueIds)
  const activeListId = useUiStore((s) => s.activeListId)
  const all = useProjectStore((s) => s.project?.cues)
  // Só as faixas da aba aberta. Passos não contam: a barra só aparece com duas ou mais músicas.
  const cues = useMemo(() => (all ? cuesOf({ cues: all }, activeListId) : undefined), [all, activeListId])
  if (!cues || cues.filter((cue) => !isStep(cue)).length < 2) return null
  const count = cues.filter((cue) => !isStep(cue) && marked.includes(cue.id)).length
  const ready = count >= 2
  return (
    <div
      role="group"
      aria-label="Faixas marcadas para tocar juntas"
      className={`flex h-14 shrink-0 items-center gap-1 rounded-lg border px-1 ${
        count > 0 ? 'border-select/60 bg-select/10' : 'border-dashed border-line'
      }`}
    >
      <button
        type="button"
        disabled={!ready}
        title={ready ? 'Toca as faixas marcadas no mesmo instante' : count === 1 ? 'Marque mais uma faixa para tocar juntas' : HINT}
        onClick={() => void playMarked()}
        className={`flex h-12 w-36 items-center gap-2 rounded-md border px-2.5 text-left transition-colors disabled:cursor-not-allowed ${
          ready ? TONE.go : 'border-transparent text-dim'
        }`}
      >
        <Play size={18} aria-hidden className="shrink-0" />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="whitespace-nowrap text-sm font-semibold">Tocar juntas</span>
          <span className="truncate text-xs opacity-80">{markedStatus(count)}</span>
        </span>
      </button>
      <IconButton label="Desmarcar" disabled={count === 0} onClick={() => useUiStore.getState().clearMarked()}>
        <X size={16} aria-hidden />
      </IconButton>
    </div>
  )
}
