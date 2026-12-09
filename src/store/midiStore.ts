import { create } from 'zustand'
import type { ShortcutId } from '../app/keymap'
import { EMPTY_MIDI_MAP, assignMidi, removeMidi, type MidiBinding, type MidiMap } from '../app/midiMap'

/**
 * Controladora MIDI: o mapa (preferência desta máquina, fora do evento e da cópia), os aparelhos
 * conectados (só nesta sessão) e a ação que está aprendendo ("Aperte um botão na controladora…").
 */
interface MidiState {
  map: MidiMap
  devices: readonly string[]
  /** Ação esperando o botão; `null` = nenhum aprender em andamento. */
  learning: ShortcutId | null

  /** Mapa lido do armazenamento: não conta como troca (nada a gravar). */
  load(map: MidiMap): void
  setDevices(names: readonly string[]): void
  startLearning(id: ShortcutId): void
  cancelLearning(): void
  /** Liga o botão à ação e encerra o aprender. Devolve quem perdeu a ligação. */
  assign(id: ShortcutId, binding: MidiBinding): ShortcutId | null
  remove(id: ShortcutId): void
}

type ChangeListener = (map: MidiMap) => void

let onChange: ChangeListener | null = null

/** Avisa cada troca do mapa (para guardar). Ler o armazenamento (`load`) não avisa. */
export function onMidiMapChange(listener: ChangeListener | null): void {
  onChange = listener
}

export const useMidiStore = create<MidiState>()((set, get) => ({
  map: EMPTY_MIDI_MAP,
  devices: [],
  learning: null,

  load: (map) => set({ map, learning: null }),
  setDevices: (devices) => set({ devices }),
  startLearning: (learning) => set({ learning }),
  cancelLearning: () => {
    if (get().learning !== null) set({ learning: null })
  },
  assign: (id, binding) => {
    const next = assignMidi(get().map, id, binding)
    set({ map: next.map, learning: null })
    onChange?.(next.map)
    return next.movedFrom
  },
  remove: (id) => {
    const next = removeMidi(get().map, id)
    if (next === get().map) return
    set({ map: next })
    onChange?.(next)
  },
}))
