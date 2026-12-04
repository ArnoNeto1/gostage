import { Play } from 'lucide-react'
import { playMarked } from '../../app/controller'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'

/**
 * "Tocar juntas" (ex.: música e locução na entrada dos formandos). O espaço da barra fica sempre
 * reservado (com duas ou mais faixas no roteiro): ela nunca empurra a lista ao aparecer ou sumir, e o
 * segundo toque de um clique duplo em "Tocar juntas" não cai numa linha (que trocaria a próxima do
 * TOCAR). Sem marcas, mostra a dica. Vale no modo edição e no ao vivo.
 */
export function MarkedBar() {
  const marked = useUiStore((s) => s.markedCueIds)
  const cues = useProjectStore((s) => s.project?.cues)
  if (!cues || cues.length < 2) return null
  const count = cues.filter((cue) => marked.includes(cue.id)).length
  return (
    <div
      role="group"
      aria-label="Faixas marcadas para tocar juntas"
      className={`mt-2 flex h-12 items-center gap-2 rounded-lg border px-3 ${
        count > 0 ? 'border-select/60 bg-select/10' : 'border-dashed border-line'
      }`}
    >
      {count === 0 ? (
        <span className="truncate text-sm text-faint">Marque as caixinhas de duas ou mais faixas para tocar juntas</span>
      ) : (
        <>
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
        </>
      )}
    </div>
  )
}
