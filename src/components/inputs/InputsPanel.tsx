import { VolumeX } from 'lucide-react'
import { cutAllInputs } from '../../app/inputActions'
import { usePlaybackStore } from '../../store/playbackStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { InputChannelRow } from './InputChannelRow'

const CUT_ALL = 'Cortar todas as entradas'

/**
 * A resposta à microfonia: o controle mais forte do cabeçalho. Na coluna estreita (1024 a 1279 px) do
 * modo edição, onde divide o cabeçalho com "+ Entrada", mostra "Cortar todas"; o nome inteiro fica
 * no `aria-label` e na dica.
 */
function CutAllButton({ editing }: { editing: boolean }) {
  return (
    <button
      type="button"
      aria-label={CUT_ALL}
      title={CUT_ALL}
      onClick={cutAllInputs}
      className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-stop bg-stop/90 px-3 text-sm font-bold text-white transition-colors hover:bg-stop"
    >
      <VolumeX size={16} aria-hidden />
      <span className={editing ? 'lg:max-xl:hidden' : undefined}>{CUT_ALL}</span>
      {editing && <span className="hidden lg:max-xl:inline">Cortar todas</span>}
    </button>
  )
}

/** Entradas ao vivo (microfone, violão, guitarra): mistura com as músicas. Some no ao vivo se não há canal. */
export function InputsPanel() {
  const channels = usePlaybackStore((s) => s.engine.inputs.channels)
  const editing = useUiStore((s) => s.mode === 'edit')
  if (channels.length === 0 && !editing) return null

  const add = (): void => useUiStore.getState().openInputDialog({ kind: 'add' })

  return (
    <section aria-label="Entradas" className="flex min-h-0 shrink-0 flex-col rounded-xl border border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1">
        <h2 className="mr-auto font-display text-2xl font-semibold">Entradas</h2>
        {channels.length > 0 && <CutAllButton editing={editing} />}
        {editing && channels.length > 0 && (
          <button
            type="button"
            onClick={add}
            className="flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-line bg-panel px-3 text-sm font-semibold text-ink transition-colors hover:border-line-strong"
          >
            + Entrada
          </button>
        )}
      </div>
      {channels.length === 0 ? (
        <div className="p-2">
          <TextButton onClick={add}>+ Entrada</TextButton>
        </div>
      ) : (
        // Teto: 4 linhas compactas e a 2ª linha de um canal caído; com mais canais, a lista rola.
        <ul className="flex max-h-[11.25rem] min-h-0 flex-col gap-1 overflow-y-auto p-1">
          {channels.map((channel) => (
            <InputChannelRow key={channel.id} channel={channel} editing={editing} />
          ))}
        </ul>
      )}
    </section>
  )
}
