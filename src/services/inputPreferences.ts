import { AudioEngine } from '../audio/AudioEngine'
import { sanitizeInputChannels } from '../audio/inputDevices'
import type { InputChannelConfig } from '../audio/types'
import { getKv, setKv } from '../persistence/db'

/** Janela de agrupamento da gravação: arrastar um fader não vira uma escrita por pixel. */
const WRITE_DEBOUNCE_MS = 400

let timer: ReturnType<typeof setTimeout> | null = null
let pending: readonly InputChannelConfig[] | null = null
let writes: Promise<void> = Promise.resolve()
let pageHideBound = false

/** Grava já a última configuração pendente. Escritas são serializadas (nunca fora de ordem). */
export function flushInputPreferences(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  const config = pending
  pending = null
  if (config) {
    writes = writes
      .then(() => setKv('inputChannels', config))
      .catch((err: unknown) => console.error('[GoStage] falha ao salvar as entradas', err))
  }
  return writes
}

/** Só grava no kv: nunca chama `load` (o eco mudança → kv → load reabriria todos os microfones). */
function persist(config: readonly InputChannelConfig[]): void {
  pending = config
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void flushInputPreferences()
  }, WRITE_DEBOUNCE_MS)
}

const onPageHide = (): void => {
  void flushInputPreferences()
}

/**
 * Carrega as entradas guardadas nesta máquina (antes da ativação) e passa a guardar cada mudança.
 * É o único lugar que chama `engine.inputs.load`.
 */
export async function loadInputChannels(): Promise<void> {
  const engine = AudioEngine.get()
  engine.inputs.load(sanitizeInputChannels(await getKv('inputChannels')))
  engine.inputs.onConfigChange(persist)
  if (!pageHideBound && typeof window !== 'undefined') {
    pageHideBound = true
    window.addEventListener('pagehide', onPageHide)
  }
}
