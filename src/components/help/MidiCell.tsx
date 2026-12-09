import { useEffect } from 'react'
import type { ShortcutId } from '../../app/keymap'
import { midiCellText } from '../../app/midiDialogText'
import { useMidiStore } from '../../store/midiStore'
import { TextButton } from '../common/buttons'

const midi = () => useMidiStore.getState()

/**
 * A ligação MIDI de uma ação: o botão da controladora, o Aprender e o Tirar. Aprendendo, o Esc cancela só o
 * aprender (a janela fica aberta: o ouvinte em captura engole o Esc antes da janela).
 */
export function MidiCell({ id, name }: { id: ShortcutId; name: string }) {
  const binding = useMidiStore((s) => s.map[id])
  const learning = useMidiStore((s) => s.learning === id)

  useEffect(() => {
    if (!learning) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.shiftKey) return
      event.preventDefault()
      event.stopImmediatePropagation()
      midi().cancelLearning()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [learning])

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span role={learning ? 'status' : undefined} className={learning ? 'font-semibold text-select' : binding ? '' : 'text-faint'}>
        {midiCellText(binding, learning)}
      </span>
      {learning ? (
        <TextButton onClick={() => midi().cancelLearning()}>Cancelar</TextButton>
      ) : (
        <>
          <TextButton title={`Aprender o botão da controladora para "${name}"`} onClick={() => midi().startLearning(id)}>
            Aprender
          </TextButton>
          {binding && (
            <TextButton title={`Tirar o botão de "${name}"`} onClick={() => midi().remove(id)}>
              Tirar
            </TextButton>
          )}
        </>
      )}
    </div>
  )
}
