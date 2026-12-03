import { VolumeX } from 'lucide-react'
import { cutAllInputs } from '../../app/inputActions'
import { usePlaybackStore } from '../../store/playbackStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { InputChannelRow } from './InputChannelRow'

/** Entradas ao vivo (microfone, violão, guitarra): mistura com as músicas. Some no ao vivo se não há canal. */
export function InputsPanel() {
  const channels = usePlaybackStore((s) => s.engine.inputs.channels)
  const editing = useUiStore((s) => s.mode === 'edit')
  if (channels.length === 0 && !editing) return null

  const add = (): void => useUiStore.getState().openInputDialog({ kind: 'add' })

  return (
    <section aria-label="Entradas" className="flex max-h-[34%] min-h-0 shrink-0 flex-col rounded-xl border border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2">
        <h2 className="mr-auto font-display text-2xl font-semibold">Entradas</h2>
        {channels.length > 0 && (
          <TextButton tone="stop" icon={<VolumeX size={15} aria-hidden />} onClick={cutAllInputs}>
            Cortar todas as entradas
          </TextButton>
        )}
        {editing && channels.length > 0 && (
          <TextButton onClick={add}>+ Entrada</TextButton>
        )}
      </div>
      {channels.length === 0 ? (
        <div className="p-2">
          <TextButton onClick={add}>+ Entrada</TextButton>
        </div>
      ) : (
        <ul className="flex min-h-0 flex-col gap-1.5 overflow-y-auto p-2">
          {channels.map((channel) => (
            <InputChannelRow key={channel.id} channel={channel} editing={editing} />
          ))}
        </ul>
      )}
    </section>
  )
}
