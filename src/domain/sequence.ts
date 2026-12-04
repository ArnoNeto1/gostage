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
