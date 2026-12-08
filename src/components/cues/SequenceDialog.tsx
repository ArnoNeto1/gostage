import { Minus, Plus } from 'lucide-react'
import { SMART_FOLLOW_DESCRIPTION, smartFollowBlock } from '../../audio/transition/smartFollowText'
import { applyFollowMessage } from '../../domain/sequence'
import { cuesOf } from '../../domain/lists'
import type { CueList } from '../../domain/types'
import { isStep } from '../../domain/steps'
import { LIMITS } from '../../domain/validation'
import { useRhythmQueue } from '../../services/rhythmQueue'
import { desktopSeparationHost, insideDesktopApp } from '../../services/separationHost'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { IconButton, TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'
import { SwitchField } from '../common/fields'

const [MIN_SECONDS, MAX_SECONDS] = LIMITS.autoFollow

/** "Sequência do roteiro": um ajuste só de emenda para o roteiro inteiro. */
export function SequenceDialog() {
  const open = useUiStore((s) => s.dialog === 'sequence')
  return open ? <SequenceBody /> : null
}

function SequenceBody() {
  const close = useUiStore((s) => s.closeDialog)
  // Os ajustes são os da lista da aba aberta.
  const activeListId = useUiStore((s) => s.activeListId)
  const list = useProjectStore((s) => s.project?.lists.find((l) => l.id === activeListId))
  const unavailable = useRhythmQueue((s) => s.unavailable)
  if (!list) return null

  // O hino é por faixa; a janela só precisa saber se a troca inteligente roda neste computador.
  const block = smartFollowBlock({ desktop: insideDesktopApp(), sharedBuffers: desktopSeparationHost() !== null, unavailable, tag: 'outro' })
  const seconds = list.sequenceFollowSeconds
  const update = (patch: Partial<CueList>): void =>
    useProjectStore.getState().updateList(list.id, patch)
  const setSeconds = (value: number): void => update({ sequenceFollowSeconds: Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, value)) })

  const apply = (): void => {
    const count = useProjectStore.getState().applyFollowToAll(list.id)
    const project = useProjectStore.getState().project
    const total = project ? cuesOf(project, list.id).filter((cue) => !isStep(cue)).length : 0
    useUiStore.getState().pushToast('info', applyFollowMessage(count, total))
  }

  return (
    <Modal title="Sequência do roteiro" onClose={close}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-dim">Emenda</span>
            <IconButton label="Diminuir a emenda" disabled={seconds <= MIN_SECONDS} onClick={() => setSeconds(seconds - 1)}>
              <Minus size={16} aria-hidden />
            </IconButton>
            <span role="status" aria-label="Emenda em segundos" className="w-12 text-center font-mono tabular-nums">
              {seconds} s
            </span>
            <IconButton label="Aumentar a emenda" disabled={seconds >= MAX_SECONDS} onClick={() => setSeconds(seconds + 1)}>
              <Plus size={16} aria-hidden />
            </IconButton>
          </div>
          <div className="min-w-64 flex-1">
            <SwitchField
              label="Troca inteligente"
              description={SMART_FOLLOW_DESCRIPTION}
              checked={list.sequenceSmartFollow}
              disabled={block !== null}
              onChange={(sequenceSmartFollow) => update({ sequenceSmartFollow })}
            />
            {block && <p className="mt-1 text-xs text-warn">{block}</p>}
          </div>
        </div>
        <SwitchField
          label="Tocar o roteiro em sequência"
          description="Toda faixa emenda na próxima com estes ajustes, inclusive as que você adicionar depois. Os ajustes de cada faixa ficam guardados, mas não valem enquanto isto estiver ligado."
          checked={list.sequenceFollow}
          onChange={(sequenceFollow) => update({ sequenceFollow })}
        />
        <SwitchField
          label="Recomeçar do início ao terminar"
          description="Quando a última faixa da lista termina, a primeira volta a tocar. Só vale com a sequência ligada."
          checked={list.loop}
          disabled={!list.sequenceFollow}
          onChange={(loop) => update({ loop })}
        />
        <div className="flex flex-col items-start gap-1.5">
          <TextButton onClick={apply}>Aplicar a todas as faixas</TextButton>
          <p className="text-xs text-dim">
            Liga a emenda em cada faixa com estes ajustes. Depois dá para mudar uma por uma. Desfazer volta tudo de uma vez.
          </p>
        </div>
      </div>
    </Modal>
  )
}
