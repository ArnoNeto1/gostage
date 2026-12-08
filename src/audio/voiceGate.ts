/** Configuração do "Abaixar com a voz" de uma entrada ao vivo. */
export interface VoiceDuckConfig {
  enabled: boolean
  /** Nível RMS (dBFS) acima do qual conta como voz. */
  thresholdDb: number
  /** Silêncio seguido (s) antes de soltar a música. */
  holdSeconds: number
}

export const DEFAULT_VOICE_DUCK: Readonly<VoiceDuckConfig> = Object.freeze({
  enabled: false,
  thresholdDb: -40,
  holdSeconds: 1.5,
})

/** Tempo seguido acima do limite para ligar (evita estalo ou batida na mesa). */
export const VOICE_ATTACK_MS = 150

const THRESHOLD_MIN = -60
const THRESHOLD_MAX = -10
const HOLD_MIN = 0.5
const HOLD_MAX = 5

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** Valida o que veio do kv: campo inválido volta ao padrão, número fora da faixa é limitado e arredondado (1 dB; 0,5 s). */
export function normalizeVoiceDuck(raw: unknown): VoiceDuckConfig {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const num = (v: unknown, fallback: number, lo: number, hi: number, step: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(clamp(v, lo, hi) / step) * step : fallback
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_VOICE_DUCK.enabled,
    thresholdDb: num(r.thresholdDb, DEFAULT_VOICE_DUCK.thresholdDb, THRESHOLD_MIN, THRESHOLD_MAX, 1),
    holdSeconds: num(r.holdSeconds, DEFAULT_VOICE_DUCK.holdSeconds, HOLD_MIN, HOLD_MAX, 0.5),
  }
}

/** Detector de voz com ataque e retenção. Puro: o tempo entra por `now` (ms), sem timers. */
export class VoiceGate {
  private active = false
  private aboveSince: number | null = null
  private belowSince: number | null = null

  /** `levelDb` do RMS; `now` em ms. Devolve se há voz agora. */
  update(levelDb: number, now: number, config: VoiceDuckConfig): boolean {
    if (levelDb > config.thresholdDb) {
      this.belowSince = null
      this.aboveSince ??= now
      if (!this.active && now - this.aboveSince >= VOICE_ATTACK_MS) this.active = true
    } else {
      this.aboveSince = null
      if (this.active) {
        this.belowSince ??= now
        if (now - this.belowSince >= config.holdSeconds * 1000) {
          this.active = false
          this.belowSince = null
        }
      }
    }
    return this.active
  }

  reset(): void {
    this.active = false
    this.aboveSince = null
    this.belowSince = null
  }
}
