import { go } from '../../app/controller'
import { keyLabel } from '../../app/keyRules'
import { channelsOfList, liveVampState } from '../../app/vampLive'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { cuesOf } from '../../domain/lists'
import { isStep, stepLineText } from '../../domain/steps'
import { useStepStore } from '../../store/stepStore'
import { goButtonText } from './liveText'
import { WaitTarget } from './WaitText'

/**
 * TOCAR: toca a faixa selecionada e avança para a seguinte (atalho: a tecla do Tocar, Espaço no padrão). Com uma
 * faixa da aba aberta repetindo o trecho, o toque só sai da repetição (SAIR DA REPETIÇÃO); saindo, o botão avisa até o fim do trecho.
 * Baixo (56 px), na fileira de cima junto dos botões de emergência, a pedido do usuário: a lista do roteiro fica com
 * o espaço.
 */
export function GoButton() {
  const ready = usePlaybackStore((s) => s.engine.ready)
  const selectedId = useUiStore((s) => s.selectedCueId)
  const activeListId = useUiStore((s) => s.activeListId)
  // Só o Repetir trecho das faixas da aba aberta: o mesmo que o go() tira da repetição.
  const allCues = useProjectStore((s) => s.project?.cues)
  const vamp = usePlaybackStore((s) => liveVampState(channelsOfList(s.engine.channels, allCues ?? [], activeListId)))
  // A posição e o total são os da lista da aba aberta.
  const index = useProjectStore((s) =>
    selectedId && s.project ? cuesOf(s.project, activeListId).findIndex((c) => c.id === selectedId) : -1,
  )
  const listName = useProjectStore((s) =>
    s.project && s.project.lists.length > 1 ? (s.project.lists.find((l) => l.id === activeListId)?.name.trim() || 'Lista') : undefined,
  )
  // Passo selecionado: o texto do passo no lugar do nome (string no store, sem re-render por frame).
  const name = useProjectStore((s) => {
    const list = s.project ? cuesOf(s.project, activeListId) : []
    const cue = index >= 0 ? list[index] : undefined
    return cue && isStep(cue) ? stepLineText(cue, list, (id) => s.assets[id]?.name) : cue?.name
  })
  const isStepSelected = useProjectStore((s) => {
    const cue = index >= 0 && s.project ? cuesOf(s.project, activeListId)[index] : undefined
    return cue !== undefined && isStep(cue)
  })
  // A espera da aba aberta (a de outra lista aparece na linha e na aba dela).
  const waiting = useStepStore((s) => s.waits[activeListId] !== undefined)
  const total = useProjectStore((s) => (s.project ? cuesOf(s.project, activeListId).length : 0))
  const hasCue = index >= 0 && name !== undefined
  const text = goButtonText({ ready, hasCue, index, total, vamp, listName, kind: isStepSelected ? 'step' : 'music' })
  const goKey = useKeymapStore((s) => s.map.go)

  return (
    <button
      type="button"
      disabled={!text.enabled}
      onClick={() => void go()}
      className="group @container flex h-14 min-w-[16rem] flex-1 items-center gap-4 rounded-xl border-2 px-4 text-left transition-colors enabled:border-go enabled:bg-go enabled:text-go-ink enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-line disabled:bg-panel-2 disabled:text-faint"
    >
      {/* SAIR DA REPETIÇÃO é comprido: menor, e quebra em duas linhas se faltar espaço. */}
      <span className={`font-display font-bold leading-none tracking-tight ${text.action === 'TOCAR' ? 'text-3xl' : 'text-lg'}`}>
        {text.action}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs font-semibold leading-tight opacity-75">
          {waiting ? <WaitTarget listId={activeListId} /> : text.caption}
        </span>
        <span className="truncate font-display text-xl font-semibold leading-tight">{hasCue ? name : '—'}</span>
      </span>
      {/* Com o botão estreito (menos de 20rem), a tecla some: o nome da próxima faixa fica com o espaço. */}
      {goKey && (
        <kbd className="hidden shrink-0 rounded-md border-2 border-current/40 px-2 py-0.5 font-mono text-xs font-bold opacity-80 @min-[20rem]:block">
          {keyLabel(goKey).toUpperCase()}
        </kbd>
      )}
    </button>
  )
}
