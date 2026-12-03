import type { Pad } from '../domain/types'
import { FADER_RAMP, MAX_PAD_VOICES, MAX_VOICES_PER_PAD, MICRO_FADE, PAD_MIN_ATTACK } from './constants'
import { padTriggerAction, type PadAction } from './decisions'
import { rampTo } from './ramp'

interface PadVoice {
  readonly source: AudioBufferSourceNode
  readonly env: GainNode
  readonly startTime: number
  readonly duration: number
  readonly loop: boolean
  stopping: boolean
  /** Instante (relógio do contexto) em que a voz vai parar, se já está saindo. */
  stopAt: number
  ended: boolean
}

interface PadStrip {
  readonly volume: GainNode
  level: number
  voices: PadVoice[]
}

/**
 * Bus B — pads. Cada disparo cria um AudioBufferSourceNode + envelope novos a partir de um
 * AudioBuffer já decodificado: latência mínima e polifonia real (o mesmo efeito pode se sobrepor).
 * Cadeia por voz: source → env (fades) → strip.volume (volume do pad) → sfxBus.
 */
export class PadPlayer {
  private readonly ctx: AudioContext
  private readonly output: AudioNode
  private readonly onChange: () => void
  private readonly strips = new Map<string, PadStrip>()

  constructor(ctx: AudioContext, output: AudioNode, onChange: () => void) {
    this.ctx = ctx
    this.output = output
    this.onChange = onChange
  }

  trigger(pad: Pad, buffer: AudioBuffer): PadAction {
    const strip = this.getStrip(pad.id, pad.volume)
    const live = strip.voices.filter((v) => !v.stopping)
    const action = padTriggerAction(pad.mode, live.length)
    if (action === 'stop') {
      for (const voice of live) this.fadeVoice(voice, pad.fadeOut)
    } else {
      if (action === 'restart') for (const voice of live) this.fadeVoice(voice, MICRO_FADE)
      this.enforceLimits(strip)
      this.startVoice(pad, strip, buffer)
    }
    this.onChange()
    return action
  }

  fadePad(padId: string, duration: number): void {
    const strip = this.strips.get(padId)
    if (!strip) return
    for (const voice of strip.voices) this.fadeVoice(voice, duration)
    this.onChange()
  }

  stopPad(padId: string): void {
    this.fadePad(padId, MICRO_FADE)
  }

  fadeAll(duration: number): void {
    for (const strip of this.strips.values()) for (const voice of strip.voices) this.fadeVoice(voice, duration)
    this.onChange()
  }

  stopAll(): void {
    this.fadeAll(MICRO_FADE)
  }

  setVolume(padId: string, volume: number): void {
    const strip = this.strips.get(padId)
    if (!strip) return
    strip.level = volume
    rampTo(strip.volume.gain, volume, FADER_RAMP, this.ctx.currentTime, FADER_RAMP)
  }

  /** Pad apagado/trocado: corta as vozes e libera o canal dele. */
  releasePad(padId: string): void {
    const strip = this.strips.get(padId)
    if (!strip) return
    for (const voice of strip.voices) this.fadeVoice(voice, MICRO_FADE)
    this.strips.delete(padId)
    setTimeout(() => {
      try {
        strip.volume.disconnect()
      } catch {
        // já desconectado
      }
    }, 100)
  }

  releaseAll(): void {
    // Apagar do Map durante a iteração é seguro em JS.
    for (const padId of this.strips.keys()) this.releasePad(padId)
  }

  /** padId → vozes soando (inclui as que estão em fade-out). */
  voiceCounts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const [padId, strip] of this.strips) if (strip.voices.length > 0) out[padId] = strip.voices.length
    return out
  }

  /** Total de vozes soando (inclui as que estão em fade-out). */
  voiceCount(): number {
    let n = 0
    for (const strip of this.strips.values()) n += strip.voices.length
    return n
  }

  /** Progresso 0–1 da voz mais recente do pad; −1 se o pad está parado. */
  progress(padId: string): number {
    const strip = this.strips.get(padId)
    const voice = strip?.voices[strip.voices.length - 1]
    if (!voice) return -1
    if (voice.duration <= 0) return 0
    const elapsed = Math.max(0, this.ctx.currentTime - voice.startTime)
    return voice.loop ? (elapsed % voice.duration) / voice.duration : Math.min(1, elapsed / voice.duration)
  }

  dispose(): void {
    for (const strip of this.strips.values()) {
      for (const voice of strip.voices) {
        voice.source.onended = null
        try {
          voice.source.stop()
        } catch {
          // já parada
        }
        voice.source.disconnect()
        voice.env.disconnect()
      }
      strip.volume.disconnect()
    }
    this.strips.clear()
  }

  private getStrip(padId: string, volume: number): PadStrip {
    let strip = this.strips.get(padId)
    if (!strip) {
      const gain = new GainNode(this.ctx, { gain: volume })
      gain.connect(this.output)
      strip = { volume: gain, level: volume, voices: [] }
      this.strips.set(padId, strip)
    } else if (strip.level !== volume) {
      strip.level = volume
      rampTo(strip.volume.gain, volume, FADER_RAMP, this.ctx.currentTime, FADER_RAMP)
    }
    return strip
  }

  private startVoice(pad: Pad, strip: PadStrip, buffer: AudioBuffer): void {
    const now = this.ctx.currentTime
    const source = new AudioBufferSourceNode(this.ctx, { buffer, loop: pad.loop })
    const env = new GainNode(this.ctx, { gain: 0 })
    source.connect(env)
    env.connect(strip.volume)
    // Ataque mínimo de 2 ms: sem click, sem amolecer o transiente.
    const attackEnd = rampTo(env.gain, 1, pad.fadeIn, now, PAD_MIN_ATTACK)
    // Sem loop: rampa final de 20 ms já agendada — arquivo que termina "cortado" não estala.
    // Um fade/stop antes disso cancela este agendamento (rampTo usa cancelScheduledValues).
    const end = now + buffer.duration
    if (!pad.loop && end - MICRO_FADE > attackEnd + MICRO_FADE) {
      env.gain.setValueAtTime(1, end - MICRO_FADE)
      env.gain.linearRampToValueAtTime(0, end)
    }
    const voice: PadVoice = {
      source,
      env,
      startTime: now,
      duration: buffer.duration,
      loop: pad.loop,
      stopping: false,
      stopAt: Number.POSITIVE_INFINITY,
      ended: false,
    }
    source.onended = () => this.cleanupVoice(strip, voice)
    strip.voices.push(voice)
    source.start(now)
  }

  /** Tetos de polifonia (contra tecla presa): as vozes mais antigas saem com micro-fade. */
  private enforceLimits(strip: PadStrip): void {
    const live = strip.voices.filter((v) => !v.stopping)
    for (let i = 0; i <= live.length - MAX_VOICES_PER_PAD; i++) this.fadeVoice(live[i], MICRO_FADE)

    let total = 0
    for (const s of this.strips.values()) for (const v of s.voices) if (!v.stopping) total++
    if (total < MAX_PAD_VOICES) return
    const oldestFirst = [...this.strips.values()]
      .flatMap((s) => s.voices.filter((v) => !v.stopping))
      .sort((a, b) => a.startTime - b.startTime)
    for (const voice of oldestFirst) {
      if (total < MAX_PAD_VOICES) break
      this.fadeVoice(voice, MICRO_FADE)
      total--
    }
  }

  /** Fade-out + stop agendado. Se a voz já está saindo, só encurta (nunca alonga) o fade. */
  private fadeVoice(voice: PadVoice, duration: number): void {
    if (voice.ended) return
    const now = this.ctx.currentTime
    const wanted = now + Math.max(duration, MICRO_FADE)
    if (voice.stopping && voice.stopAt <= wanted) return
    voice.stopping = true
    const end = rampTo(voice.env.gain, 0, duration, now)
    voice.stopAt = end
    try {
      voice.source.stop(end + 0.005)
    } catch {
      // já parada
    }
  }

  private cleanupVoice(strip: PadStrip, voice: PadVoice): void {
    if (voice.ended) return
    voice.ended = true
    voice.source.onended = null
    voice.source.disconnect()
    voice.env.disconnect()
    const index = strip.voices.indexOf(voice)
    if (index >= 0) strip.voices.splice(index, 1)
    this.onChange()
  }
}
