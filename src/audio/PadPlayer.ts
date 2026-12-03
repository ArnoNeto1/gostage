import type { Pad } from '../domain/types'
import { FADER_RAMP, MAX_PAD_VOICES, MAX_VOICES_PER_PAD, MICRO_FADE, PAD_MIN_ATTACK } from './constants'
import {
  crossfadeLoopTail,
  loopCrossfadeFor,
  padTriggerAction,
  playRegion,
  regionProgress,
  type PadAction,
  type PlayRegion,
} from './decisions'
import { rampTo, scheduleEndRamp } from './ramp'

interface PadVoice {
  readonly source: AudioBufferSourceNode
  readonly env: GainNode
  readonly startTime: number
  /** Duração do trecho que a voz toca (uma volta, se repete). */
  readonly duration: number
  readonly loop: boolean
  /** Repetindo com emenda cruzada: onde cada volta recomeça dentro do trecho (s); 0 sem emenda. */
  readonly loopStart: number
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

/** Trecho de repetição pronto: a cópia do trecho com a emenda cruzada já feita. */
interface LoopTake {
  /** Trecho e emenda (em amostras) de que a cópia foi feita. */
  readonly key: string
  readonly buffer: AudioBuffer
  /** Onde cada volta recomeça (s). */
  readonly loopStart: number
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
  /** Emenda das repetições (s), dos ajustes do evento: a mesma das faixas do roteiro. */
  private readonly loopCrossfade: () => number
  private readonly strips = new Map<string, PadStrip>()
  /** Cópia do trecho com emenda, por áudio decodificado: sai da memória junto com ele. */
  private readonly loops = new WeakMap<AudioBuffer, LoopTake>()

  constructor(ctx: AudioContext, output: AudioNode, onChange: () => void, loopCrossfade: () => number = () => 0) {
    this.ctx = ctx
    this.output = output
    this.onChange = onChange
    this.loopCrossfade = loopCrossfade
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

  /** Progresso 0–1 da voz mais recente do pad, dentro do trecho (Começo/Fim); −1 se o pad está parado. */
  progress(padId: string): number {
    const strip = this.strips.get(padId)
    const voice = strip?.voices[strip.voices.length - 1]
    if (!voice) return -1
    return regionProgress(this.ctx.currentTime - voice.startTime, voice.duration, voice.loop, voice.loopStart)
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
    // Só o trecho (Começo/Fim): a voz começa no Começo e, repetindo, a volta é só o trecho.
    const region = playRegion(buffer.duration, pad.trimIn, pad.trimOut)
    // Repetindo com emenda: toca a cópia do trecho com o fim já misturado ao começo.
    const take = pad.loop ? this.loopTake(buffer, region) : null
    const source = take
      ? new AudioBufferSourceNode(this.ctx, {
          buffer: take.buffer,
          loop: true,
          loopStart: take.loopStart,
          loopEnd: take.buffer.duration,
        })
      : new AudioBufferSourceNode(this.ctx, {
          buffer,
          loop: pad.loop,
          loopStart: region.start,
          loopEnd: region.end,
        })
    const env = new GainNode(this.ctx, { gain: 0 })
    source.connect(env)
    env.connect(strip.volume)
    // Ataque mínimo de 2 ms: sem click, sem amolecer o transiente.
    const attackEnd = rampTo(env.gain, 1, pad.fadeIn, now, PAD_MIN_ATTACK)
    // Sem repetir: rampa final de 20 ms já agendada, terminando no Fim do trecho (ou no fim do
    // arquivo) — corte que não cai num silêncio não estala. Um fade/stop antes disso cancela
    // este agendamento (rampTo usa cancelScheduledValues).
    if (!pad.loop) scheduleEndRamp(env.gain, now, attackEnd, now + region.length)
    const voice: PadVoice = {
      source,
      env,
      startTime: now,
      duration: region.length,
      loop: pad.loop,
      loopStart: take ? take.loopStart : 0,
      stopping: false,
      stopAt: Number.POSITIVE_INFINITY,
      ended: false,
    }
    source.onended = () => this.cleanupVoice(strip, voice)
    strip.voices.push(voice)
    // Repetindo, toca até desligar; sem repetir, a voz para sozinha no Fim do trecho.
    if (take) source.start(now, 0)
    else if (pad.loop) source.start(now, region.start)
    else source.start(now, region.start, region.length)
  }

  /**
   * Cópia do trecho com a emenda cruzada das repetições (feita no primeiro toque e guardada até o
   * trecho ou a emenda mudarem). `null` = emenda desligada ou trecho curto demais: repete direto.
   */
  private loopTake(buffer: AudioBuffer, region: PlayRegion): LoopTake | null {
    const fade = loopCrossfadeFor(region.length, this.loopCrossfade())
    if (!(fade > 0)) return null
    const rate = buffer.sampleRate
    const from = Math.round(region.start * rate)
    const to = Math.min(buffer.length, Math.round(region.end * rate))
    const fadeFrames = Math.round(fade * rate)
    if (fadeFrames < 2 || to - from < 2 * fadeFrames) return null
    const key = `${from}:${to}:${fadeFrames}`
    const cached = this.loops.get(buffer)
    if (cached?.key === key) return cached
    const copy = new AudioBuffer({ length: to - from, numberOfChannels: buffer.numberOfChannels, sampleRate: rate })
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = copy.getChannelData(channel)
      samples.set(buffer.getChannelData(channel).subarray(from, to))
      crossfadeLoopTail(samples, fadeFrames)
    }
    const take: LoopTake = { key, buffer: copy, loopStart: fadeFrames / rate }
    this.loops.set(buffer, take)
    return take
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
