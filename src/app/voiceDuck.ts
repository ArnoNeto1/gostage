import { AudioEngine } from '../audio/AudioEngine'
import { DB_FLOOR, linToDb } from '../audio/metering'
import type { InputChannelState, InputMeterReading } from '../audio/types'
import { DEFAULT_VOICE_DUCK, normalizeVoiceDuck, VoiceGate, type VoiceDuckConfig } from '../audio/voiceGate'
import { loadVoiceDuck, saveVoiceDuck } from '../services/voiceDuckPreferences'
import { useUiStore } from '../store/uiStore'
import { useVoiceStore } from '../store/voiceStore'
import { voiceOffMessage } from './voiceText'

/** Intervalo do laço que escuta as entradas (ms). */
const TICK_MS = 50

/** O que o laço usa do motor e do relógio (os testes trocam por dublês). */
export interface VoiceDuckDeps {
  channels(): readonly Pick<InputChannelState, 'id' | 'connection'>[]
  readMeter(id: string, out: InputMeterReading): boolean
  setAutoDuck(on: boolean): void
  now(): number
  /** O motor que recebe o aviso: trocado (descartado e criado de novo), começa sem voz e precisa ouvir de novo. */
  engine(): unknown
}

function defaultDeps(): VoiceDuckDeps {
  return {
    channels: () => AudioEngine.get().inputs.snapshot.channels,
    readMeter: (id, out) => AudioEngine.get().inputs.readMeter(id, out),
    setAutoDuck: (on) => AudioEngine.get().setAutoDuck(on),
    now: () => performance.now(),
    engine: () => AudioEngine.get(),
  }
}

const sameVoiced = (a: Record<string, boolean>, b: Record<string, boolean>): boolean => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => b[k] === a[k])
}

/**
 * Liga o laço da voz: a cada 50 ms lê o RMS de cada entrada ligada e conectada, passa no detector dela
 * e avisa o motor só quando "alguém com voz" muda. Entrada desligada ou que some tem o detector zerado.
 * Entrada sem conexão (ou com o medidor fechado) conta como silêncio, com o tempo de espera: um aparelho
 * que pisca no meio da voz não faz a música subir e descer. Erro ao ler uma entrada conta como silêncio
 * só para ela. Retorna a função que desliga (e solta o automático).
 */
export function startVoiceDuck(deps: Partial<VoiceDuckDeps> = {}): () => void {
  const d: VoiceDuckDeps = { ...defaultDeps(), ...deps }
  const gates = new Map<string, VoiceGate>()
  /** Entradas cujo erro de leitura já foi registrado (evita uma linha a cada 50 ms). */
  const failing = new Set<string>()
  const reading: InputMeterReading = { rms: 0, peak: 0 }
  let ducking = false
  /** Motor que ouviu o último aviso. */
  let engine: unknown = undefined

  const levelOf = (id: string): number | null => {
    try {
      if (!d.readMeter(id, reading)) return null
      failing.delete(id)
      return linToDb(reading.rms)
    } catch (error) {
      if (!failing.has(id)) {
        failing.add(id)
        console.error(`[voiceDuck] falha ao ler o medidor da entrada ${id}`, error)
      }
      return DB_FLOOR
    }
  }

  const tick = (): void => {
    const { configs } = useVoiceStore.getState()
    const now = d.now()
    const current = d.engine()
    if (current !== engine) {
      // Motor novo começa sem voz: o laço avisa de novo se alguém estiver falando.
      engine = current
      ducking = false
    }
    const voiced: Record<string, boolean> = {}
    let any = false
    for (const channel of d.channels()) {
      const config = configs[channel.id]
      let gate = gates.get(channel.id)
      if (!gate) gates.set(channel.id, (gate = new VoiceGate()))
      let on = false
      if (config?.enabled) {
        const level = channel.connection === 'ok' ? levelOf(channel.id) : null
        on = gate.update(level ?? DB_FLOOR, now, config)
      } else {
        gate.reset()
      }
      voiced[channel.id] = on
      any ||= on
    }
    // Entrada que saiu da mesa: o detector vai embora junto (volta do zero se reaparecer).
    for (const id of gates.keys()) {
      if (!(id in voiced)) {
        gates.delete(id)
        failing.delete(id)
      }
    }
    if (!sameVoiced(voiced, useVoiceStore.getState().voiced)) useVoiceStore.setState({ voiced })
    if (any !== ducking) {
      // Só grava depois que o motor aceitou: se lançar, tenta de novo no próximo tick.
      d.setAutoDuck(any)
      ducking = any
    }
  }

  /** Um erro no tick foi registrado e ainda não houve tick limpo (evita uma linha a cada 50 ms). */
  let tickFailing = false
  const safeTick = (): void => {
    try {
      tick()
      tickFailing = false
    } catch (error) {
      if (!tickFailing) {
        tickFailing = true
        console.error('[voiceDuck] falha no laço da voz', error)
      }
    }
  }

  // Um laço só: ligar de novo desliga o anterior.
  running?.()
  const timer = setInterval(safeTick, TICK_MS)
  let stopped = false
  const stop = (): void => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    if (running === stop) running = null
    if (ducking) {
      ducking = false
      try {
        d.setAutoDuck(false)
      } catch (error) {
        console.error('[voiceDuck] falha ao soltar o automático', error)
      }
    }
    if (Object.keys(useVoiceStore.getState().voiced).length > 0) useVoiceStore.setState({ voiced: {} })
  }
  running = stop
  return stop
}

/** O laço ligado agora (`null` = nenhum). */
let running: (() => void) | null = null

/**
 * Lê a configuração guardada para a store. Nunca lança: falha só registra. O que a tela mudou antes da
 * leitura terminar vale mais que o guardado e, nesse caso, o conjunto é gravado de uma vez.
 */
export async function loadVoiceDuckConfigs(load: () => Promise<Record<string, VoiceDuckConfig>> = loadVoiceDuck): Promise<void> {
  let stored: Record<string, VoiceDuckConfig> = {}
  try {
    stored = await load()
  } catch (error) {
    console.error('[GoStage] falha ao ler o abaixar com a voz', error)
  }
  const edited = useVoiceStore.getState().configs
  const configs = { ...stored, ...edited }
  useVoiceStore.setState({ configs, loaded: true })
  if (Object.keys(edited).length > 0) saveVoiceDuck(configs)
}

/**
 * Muda a configuração de uma entrada (a tela chama); valida e grava todas, agrupado. Antes da leitura
 * da configuração guardada só muda a store (gravar o mapa parcial apagaria as outras entradas no disco).
 */
export function setVoiceDuck(id: string, patch: Partial<VoiceDuckConfig>): void {
  const { configs, loaded } = useVoiceStore.getState()
  const next = { ...configs, [id]: normalizeVoiceDuck({ ...(configs[id] ?? DEFAULT_VOICE_DUCK), ...patch }) }
  useVoiceStore.setState({ configs: next })
  if (loaded) saveVoiceDuck(next)
}

/** Selo "voz" da entrada clicado: desliga o abaixar pela voz dela na hora e avisa (saída rápida ao vivo). */
export function turnOffVoiceDuck(id: string, name: string): void {
  setVoiceDuck(id, { enabled: false })
  useUiStore.getState().pushToast('info', voiceOffMessage(name))
}
