import { AudioEngine } from '../audio/AudioEngine'
import { DB_FLOOR, linToDb } from '../audio/metering'
import type { InputChannelState, InputMeterReading } from '../audio/types'
import { DEFAULT_VOICE_DUCK, normalizeVoiceDuck, VoiceGate, type VoiceDuckConfig } from '../audio/voiceGate'
import { saveVoiceDuck } from '../services/voiceDuckPreferences'
import { useVoiceStore } from '../store/voiceStore'

/** Intervalo do laço que escuta as entradas (ms). */
const TICK_MS = 50

/** O que o laço usa do motor e do relógio (os testes trocam por dublês). */
export interface VoiceDuckDeps {
  channels(): readonly Pick<InputChannelState, 'id' | 'connection'>[]
  readMeter(id: string, out: InputMeterReading): boolean
  setAutoDuck(on: boolean): void
  now(): number
}

function defaultDeps(): VoiceDuckDeps {
  return {
    channels: () => AudioEngine.get().inputs.snapshot.channels,
    readMeter: (id, out) => AudioEngine.get().inputs.readMeter(id, out),
    setAutoDuck: (on) => AudioEngine.get().setAutoDuck(on),
    now: () => performance.now(),
  }
}

const sameVoiced = (a: Record<string, boolean>, b: Record<string, boolean>): boolean => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => b[k] === a[k])
}

/**
 * Liga o laço da voz: a cada 50 ms lê o RMS de cada entrada ligada e conectada, passa no detector dela
 * e avisa o motor só quando "alguém com voz" muda. Entrada desligada, sem conexão ou que some tem o
 * detector zerado (silêncio). Erro ao ler uma entrada conta como silêncio só para ela. Retorna a função
 * que desliga (e solta o automático).
 */
export function startVoiceDuck(deps: Partial<VoiceDuckDeps> = {}): () => void {
  const d: VoiceDuckDeps = { ...defaultDeps(), ...deps }
  const gates = new Map<string, VoiceGate>()
  /** Entradas cujo erro de leitura já foi registrado (evita uma linha a cada 50 ms). */
  const failing = new Set<string>()
  const reading: InputMeterReading = { rms: 0, peak: 0 }
  let ducking = false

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
    const voiced: Record<string, boolean> = {}
    let any = false
    for (const channel of d.channels()) {
      const config = configs[channel.id]
      let gate = gates.get(channel.id)
      if (!gate) gates.set(channel.id, (gate = new VoiceGate()))
      let on = false
      if (config?.enabled && channel.connection === 'ok') {
        const level = levelOf(channel.id)
        if (level === null) gate.reset()
        else on = gate.update(level, now, config)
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
      ducking = any
      d.setAutoDuck(any)
    }
  }

  const timer = setInterval(tick, TICK_MS)
  return () => {
    clearInterval(timer)
    if (ducking) {
      ducking = false
      d.setAutoDuck(false)
    }
    if (Object.keys(useVoiceStore.getState().voiced).length > 0) useVoiceStore.setState({ voiced: {} })
  }
}

/** Muda a configuração de uma entrada (a tela chama); valida e grava todas, agrupado. */
export function setVoiceDuck(id: string, patch: Partial<VoiceDuckConfig>): void {
  const configs = useVoiceStore.getState().configs
  const next = { ...configs, [id]: normalizeVoiceDuck({ ...(configs[id] ?? DEFAULT_VOICE_DUCK), ...patch }) }
  useVoiceStore.setState({ configs: next })
  saveVoiceDuck(next)
}
