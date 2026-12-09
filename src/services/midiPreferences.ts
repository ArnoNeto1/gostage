import { parseMidiMap, serializeMidiMap, type MidiMap } from '../app/midiMap'
import { getKv, setKv } from '../persistence/db'
import { onMidiMapChange, useMidiStore } from '../store/midiStore'

// O mapa MIDI fica no kv do app (`midimap`): vale para todos os eventos desta máquina e não vai no evento
// nem na cópia de segurança.

let writes: Promise<void> = Promise.resolve()

/** Grava o mapa, uma escrita depois da outra (nunca fora de ordem). */
function save(map: MidiMap): void {
  writes = writes
    .then(() => setKv('midimap', serializeMidiMap(map)))
    .catch((err: unknown) => console.error('[GoStage] falha ao salvar o mapa MIDI', err))
}

/** Lê as ligações guardadas (o que não vale é descartado) e passa a guardar cada troca. Nunca lança. */
export async function loadMidiMap(): Promise<void> {
  try {
    useMidiStore.getState().load(parseMidiMap(await getKv('midimap')))
  } catch (err) {
    console.warn('[GoStage] não deu para ler o mapa MIDI; fica sem ligações', err)
  }
  onMidiMapChange(save)
}

/** As gravações pendentes (para esperar o fim delas). */
export function midiWrites(): Promise<void> {
  return writes
}
