import { normalizeVoiceDuck, type VoiceDuckConfig } from '../audio/voiceGate'
import { getKv, setKv } from '../persistence/db'

/** Janela de agrupamento da gravação: arrastar o limite não vira uma escrita por pixel. */
const WRITE_DEBOUNCE_MS = 400

let timer: ReturnType<typeof setTimeout> | null = null
let pending: Record<string, VoiceDuckConfig> | null = null
let writes: Promise<void> = Promise.resolve()
let pageHideBound = false

/** Grava já a última configuração pendente. Escritas são serializadas (nunca fora de ordem). */
export function flushVoiceDuck(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  const all = pending
  pending = null
  if (all) {
    writes = writes
      .then(() => setKv('voiceDuck', all))
      .catch((err: unknown) => console.error('[GoStage] falha ao salvar o abaixar com a voz', err))
  }
  return writes
}

const onPageHide = (): void => {
  void flushVoiceDuck()
}

/** Configuração por id de entrada. Id com config inválida vira o padrão; kv inválido vira vazio. */
export async function loadVoiceDuck(): Promise<Record<string, VoiceDuckConfig>> {
  const raw = await getKv('voiceDuck')
  // Sem protótipo: uma chave como "__proto__" vinda do kv não mexe no objeto.
  const out: Record<string, VoiceDuckConfig> = Object.create(null) as Record<string, VoiceDuckConfig>
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    for (const [id, cfg] of Object.entries(raw)) {
      if (id === '__proto__') continue
      out[id] = normalizeVoiceDuck(cfg)
    }
  }
  return out
}

/** Gravação agrupada (400 ms), com flush ao fechar a janela. */
export function saveVoiceDuck(all: Record<string, VoiceDuckConfig>): void {
  pending = all
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void flushVoiceDuck()
  }, WRITE_DEBOUNCE_MS)
  if (!pageHideBound && typeof window !== 'undefined') {
    pageHideBound = true
    window.addEventListener('pagehide', onPageHide)
  }
}
