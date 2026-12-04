import { Play } from 'lucide-react'
import { playMarked } from '../../app/controller'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'

/**
 * "Tocar juntas" (ex.: música e locução na entrada dos formandos): aparece quando há faixas marcadas
 * no roteiro; o botão vale com duas ou mais. Vale no modo edição e no ao vivo.
 */
export function MarkedBar() {
  const marked = useUiStore((s) => s.markedCueIds)
  const cues = useProjectStore((s) => s.project?.cues)
  const count = cues ? cues.filter((cue) => marked.includes(cue.id)).length : 0
  if (count === 0) return null
  return (
    <div
      role="group"
      aria-label="Faixas marcadas para tocar juntas"
      className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-select/60 bg-select/10 px-3 py-2"
    >
      <span className="mr-auto text-sm font-semibold text-ink">{count === 1 ? '1 marcada' : `${count} marcadas`}</span>
      <TextButton
        tone="go"
        icon={<Play size={16} aria-hidden />}
        disabled={count < 2}
        title={count < 2 ? 'Marque mais uma faixa para tocar juntas' : 'Toca as faixas marcadas no mesmo instante'}
        onClick={() => void playMarked()}
      >
        Tocar juntas
      </TextButton>
      <TextButton onClick={() => useUiStore.getState().clearMarked()}>Desmarcar</TextButton>
    </div>
  )
}
