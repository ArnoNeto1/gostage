import type { Cue, ProjectSettings } from './types'

/** A emenda que vale para uma faixa: a dela, ou a do roteiro quando a chave está ligada. */
export interface EffectiveFollow {
  autoFollow: boolean
  autoFollowSeconds: number
  smartFollow: boolean
}

export function effectiveFollow(cue: Cue, settings: ProjectSettings): EffectiveFollow {
  if (!settings.sequenceFollow) {
    return { autoFollow: cue.autoFollow, autoFollowSeconds: cue.autoFollowSeconds, smartFollow: cue.smartFollow }
  }
  return { autoFollow: true, autoFollowSeconds: settings.sequenceFollowSeconds, smartFollow: settings.sequenceSmartFollow }
}

/** A faixa com a emenda efetiva; sem a chave ligada, devolve o mesmo objeto. */
export function withEffectiveFollow(cue: Cue, settings: ProjectSettings): Cue {
  if (!settings.sequenceFollow) return cue
  return { ...cue, ...effectiveFollow(cue, settings) }
}

const seconds = (value: number): string => `${value.toLocaleString('pt-BR')} s`

/** Selo do cabeçalho do roteiro: "Em sequência (6 s)"; `null` com a chave desligada. */
export function sequenceBadge(settings: ProjectSettings): string | null {
  return settings.sequenceFollow ? `Em sequência (${seconds(settings.sequenceFollowSeconds)})` : null
}

/** Motivo dos interruptores da faixa ficarem travados; `null` com a chave desligada. */
export function sequenceLockText(settings: ProjectSettings): string | null {
  return settings.sequenceFollow ? `Pelo roteiro em sequência (${seconds(settings.sequenceFollowSeconds)})` : null
}
