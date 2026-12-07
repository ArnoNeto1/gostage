import { sanitizeKeymap, serializeKeymap, type KeyMap } from '../app/keymap'
import { getKv, setKv } from '../persistence/db'
import { onKeymapChange, useKeymapStore } from '../store/keymapStore'

// As teclas de atalho do operador ficam no kv do app: valem para todos os eventos desta máquina e não
// vão no evento nem na cópia de segurança.

let writes: Promise<void> = Promise.resolve()

/** Grava o mapa, uma escrita depois da outra (nunca fora de ordem). */
function save(map: KeyMap): void {
  writes = writes
    .then(() => setKv('keymap', serializeKeymap(map)))
    .catch((err: unknown) => console.error('[GoStage] falha ao salvar as teclas de atalho', err))
}

/** Lê as teclas guardadas (o que não vale volta ao padrão) e passa a guardar cada troca do operador. */
export async function loadKeymap(): Promise<void> {
  useKeymapStore.getState().load(sanitizeKeymap(await getKv('keymap')))
  onKeymapChange(save)
}

/** As gravações pendentes (para esperar o fim delas). */
export function keymapWrites(): Promise<void> {
  return writes
}
