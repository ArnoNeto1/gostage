import type { ProjectSettings } from '../domain/types'
import type { CueChannel } from './CueChannel'
import type { CuePlayer } from './CuePlayer'
import type { PreviewOutput } from './PreviewOutput'
import type { ChannelTiming } from './types'

export interface ChannelCommandsDeps {
  cues: () => CuePlayer | null
  preview: PreviewOutput
  /** Estado do AudioContext (`undefined` se o motor ainda não ativou). */
  ctxState: () => string | undefined
  resume: () => void
  manualFadeOut: () => number
  /** O jeito do botão Abaixar e o volume do fundo (ajustes do evento). */
  lowering: () => Pick<ProjectSettings, 'lowerMode' | 'lowerLevel'>
}

/**
 * Comandos do operador sobre um canal já tocando: do roteiro (CuePlayer) ou da prévia no fone
 * (ids de canal são únicos entre os dois). O AudioEngine repassa para cá.
 */
export class ChannelCommands {
  private readonly deps: ChannelCommandsDeps

  constructor(deps: ChannelCommandsDeps) {
    this.deps = deps
  }

  /** Comando do operador (`touch`): antes, desfaz a troca alinhada pendente que sai dele (o volume do canal não desfaz). */
  private channel(id: string, touch = true): CueChannel | undefined {
    const cues = this.deps.cues()
    if (touch) cues?.touch(id)
    return cues?.get(id) ?? this.deps.preview.get(id)
  }

  pause(id: string): void {
    this.channel(id)?.pause()
  }

  resume(id: string): void {
    const ch = this.channel(id)
    if (!ch) return
    if (this.deps.ctxState() !== 'running') this.deps.resume()
    ch.resume()
  }

  seek(id: string, position: number): void {
    this.channel(id)?.seek(position)
  }

  setVolume(id: string, volume: number): void {
    this.channel(id, false)?.setVolume(volume)
  }

  setLoop(id: string, loop: boolean): void {
    this.channel(id)?.setLoop(loop)
  }

  /** Abaixar e parar: fade-out e fim. */
  fadeOut(id: string, duration: number = this.deps.manualFadeOut()): void {
    this.deps.cues()?.markCut(id)
    this.channel(id)?.fadeOut(duration)
  }

  /**
   * Abaixar sem parar, no jeito do ajuste e no tempo do botão Abaixar. Como o volume, não desfaz a troca pendente
   * que sai dele: no fundo, ela segue; muda ou pausando, a própria troca se desfaz.
   */
  lower(id: string): void {
    const { lowerMode, lowerLevel } = this.deps.lowering()
    this.channel(id, false)?.lower(lowerMode, lowerLevel, this.deps.manualFadeOut())
  }

  /** Subir: volta ao volume normal no tempo do botão Abaixar, ou em `duration` (a pausada pelo Abaixar retoma). */
  raise(id: string, duration: number = this.deps.manualFadeOut()): void {
    const ch = this.channel(id, false)
    if (!ch) return
    if (this.deps.ctxState() !== 'running') this.deps.resume()
    ch.raise(duration)
  }

  /**
   * Volume do passo, em `duration` e sem desfazer a troca pendente (como o Abaixar): 1 sobe ao normal; entre 0 e 1,
   * vai ao fundo nesse volume; 0 fica muda, ou sai e acaba com `stopAtZero` (o Abaixar e parar, que é corte).
   * Volume inválido (não finito ou negativo) não faz nada.
   */
  level(id: string, level: number, duration: number, stopAtZero: boolean): void {
    if (!Number.isFinite(level) || level < 0) return
    if (level >= 1) this.raise(id, duration)
    else if (level > 0) this.channel(id, false)?.lower('fundo', level, duration)
    else if (stopAtZero) this.fadeOut(id, duration)
    else this.channel(id, false)?.lower('mudo', 0, duration)
  }

  stop(id: string): void {
    this.deps.cues()?.markCut(id)
    this.channel(id)?.stop()
  }

  /** O TOCAR com a faixa repetindo o trecho: sai no fim da volta. Não é um toque: a troca pendente que sai dele segue. */
  exitVamp(id: string): void {
    this.channel(id, false)?.exitVamp()
  }

  /** Preenche os tempos do canal (sem alocar). `false` se o canal não existe. */
  readTiming(id: string, out: ChannelTiming): boolean {
    return (this.deps.cues()?.readTiming(id, out) ?? false) || this.deps.preview.readTiming(id, out)
  }
}
