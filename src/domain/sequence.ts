import type { Cue, ProjectSettings } from './types'

/** A emenda que vale para uma faixa: a dela, ou a do roteiro quando a chave está ligada. */
export interface EffectiveFollow {
  autoFollow: boolean
  autoFollowSeconds: number
  smartFollow: boolean
}

export function effectiveFollow(cue: Cue, settings: ProjectSettings): EffectiveFollow {
  // Faixa com Repetir fica fora da sequência (ela só sai quando o operador abaixar); o hino emenda
  // normalmente, mas nunca usa a troca inteligente.
  if (!settings.sequenceFollow || cue.loop) {
    return { autoFollow: cue.autoFollow, autoFollowSeconds: cue.autoFollowSeconds, smartFollow: cue.smartFollow }
  }
  return { autoFollow: true, autoFollowSeconds: settings.sequenceFollowSeconds, smartFollow: settings.sequenceSmartFollow && cue.tag !== 'hino' }
}

/** A faixa com a emenda efetiva; sem a chave ligada, devolve o mesmo objeto. */
export function withEffectiveFollow(cue: Cue, settings: ProjectSettings): Cue {
  if (!settings.sequenceFollow) return cue
  return { ...cue, ...effectiveFollow(cue, settings) }
}

/** Aviso depois de "Emendar todas": quantas faixas mudaram, ou por que nenhuma mudou. */
export function applyFollowMessage(changed: number, total: number): string {
  if (changed === 1) return 'Emenda ligada em 1 faixa'
  if (changed > 1) return `Emenda ligada em ${changed} faixas`
  return total === 0 ? 'O roteiro ainda não tem faixas.' : 'Todas as faixas já emendam com estes ajustes.'
}

const seconds = (value: number): string => `${value.toLocaleString('pt-BR')} s`

/** Selo do cabeçalho do roteiro: "Em sequência (6 s)"; `null` com a chave desligada. */
export function sequenceBadge(settings: ProjectSettings): string | null {
  return settings.sequenceFollow ? `Em sequência (${seconds(settings.sequenceFollowSeconds)})` : null
}

/** Texto do botão da barra do roteiro: o que o clique faz (desligado, liga; ligado, desliga, com os segundos). */
export function sequenceToggleLabel(settings: ProjectSettings): string {
  return settings.sequenceFollow ? `Desligar sequência (${seconds(settings.sequenceFollowSeconds)})` : 'Tocar em sequência'
}

/** Motivo dos interruptores da faixa ficarem travados; `null` com a chave desligada. */
export function sequenceLockText(settings: ProjectSettings): string | null {
  return settings.sequenceFollow ? `Pelo roteiro em sequência (${seconds(settings.sequenceFollowSeconds)})` : null
}
