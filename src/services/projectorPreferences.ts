import { getKv, setKv } from '../persistence/db'
import { onProjectorPrefsChange, useProjectorStore, type ProjectorPrefs } from '../store/projectorStore'

// Telão: o monitor escolhido e se estava aberto ficam no kv do app (`projector`): valem para este computador
// e não vão no evento nem na cópia de segurança.

export { onProjectorPrefsChange }

const MAX_ID = 200

let writes: Promise<void> = Promise.resolve()

/** Grava as preferências, uma escrita depois da outra (nunca fora de ordem). */
function save(prefs: ProjectorPrefs): void {
  writes = writes
    .then(() => setKv('projector', { targetId: prefs.targetId, open: prefs.open }))
    .catch((err: unknown) => console.error('[GoStage] falha ao salvar as preferências do telão', err))
}

/** O que foi guardado, com o que não vale descartado. */
export function parseProjectorPrefs(value: unknown): ProjectorPrefs {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const id = v.targetId
  return {
    targetId: typeof id === 'string' && id.length > 0 && id.length <= MAX_ID ? id : null,
    open: v.open === true,
  }
}

/** Lê as preferências guardadas e passa a guardar cada troca. Nunca lança. */
export async function loadProjectorPrefs(): Promise<ProjectorPrefs> {
  let prefs: ProjectorPrefs = { targetId: null, open: false }
  try {
    prefs = parseProjectorPrefs(await getKv('projector'))
    useProjectorStore.getState().loadPrefs(prefs)
  } catch (err) {
    console.warn('[GoStage] não deu para ler as preferências do telão', err)
  }
  onProjectorPrefsChange(save)
  return prefs
}
