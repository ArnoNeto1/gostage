import { go } from '../../app/controller'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'

/** GO / PRÓXIMA CUE: dispara a cue selecionada e avança para a seguinte (atalho: Espaço). */
export function GoButton() {
  const ready = usePlaybackStore((s) => s.engine.ready)
  const selectedId = useUiStore((s) => s.selectedCueId)
  const index = useProjectStore((s) => (selectedId ? (s.project?.cues.findIndex((c) => c.id === selectedId) ?? -1) : -1))
  const name = useProjectStore((s) => (index >= 0 ? s.project?.cues[index]?.name : undefined))
  const total = useProjectStore((s) => s.project?.cues.length ?? 0)
  const hasCue = index >= 0 && name !== undefined
  const enabled = ready && hasCue

  let caption: string
  if (!ready) caption = 'Ative o áudio para começar'
  else if (hasCue) caption = `Próxima: cue ${String(index + 1).padStart(2, '0')} de ${total}`
  else caption = total > 0 ? 'Fim do roteiro' : 'Roteiro vazio'

  return (
    <button
      type="button"
      disabled={!enabled}
      onClick={() => void go()}
      className="group flex h-24 w-full items-center gap-5 rounded-xl border-2 px-5 text-left transition-colors enabled:border-go enabled:bg-go enabled:text-go-ink enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-line disabled:bg-panel-2 disabled:text-faint"
    >
      <span className="font-display text-7xl font-bold leading-none tracking-tight">GO</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-semibold opacity-75">{caption}</span>
        <span className="truncate font-display text-3xl font-semibold leading-tight">{hasCue ? name : '—'}</span>
      </span>
      <kbd className="shrink-0 rounded-md border-2 border-current/40 px-2.5 py-1 font-mono text-sm font-bold opacity-80">
        ESPAÇO
      </kbd>
    </button>
  )
}
