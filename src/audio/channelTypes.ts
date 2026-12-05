import type { Cue } from '../domain/types'
import type { AssetRegistry } from './AssetRegistry'
import type { CueChannel } from './CueChannel'
import type { FollowDue } from './followPlan'

export interface ChannelHooks {
  onChange(channel: CueChannel): void
  onEnded(channel: CueChannel): void
  onError(channel: CueChannel, message: string): void
  /** Hora de emendar na próxima (uma vez por disparo): a duração da troca e o plano que ela cumpre. */
  onFollow(channel: CueChannel, due: FollowDue): void
}

export interface CueChannelOptions {
  ctx: AudioContext
  output: AudioNode
  registry: AssetRegistry
  cue: Cue
  loopCrossfade: number
  /** Ganho linear de "Nivelar o volume das músicas" (1 = sem ajuste). */
  leveling: number
  /** Posição (s, no arquivo) em que o disparo começa (emenda com plano); sem isso, no Trim In. */
  startAt?: number
  /** Onde a faixa passa a soar, se depois de `startAt`: o ponto de entrada da troca na batida (o pré-rolo vem antes). */
  entryAt?: number
  hooks: ChannelHooks
}
