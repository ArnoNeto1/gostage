import type { Cue, CueList, ProjectSettings } from './types'

/** Os campos da sequência: os mesmos nomes em `ProjectSettings` (a do evento antigo) e em `CueList` (a de cada lista). */
export type SequenceFields = Pick<ProjectSettings, 'sequenceFollow' | 'sequenceFollowSeconds' | 'sequenceSmartFollow'>
/** De onde vem a sequência de uma faixa: a lista dela, ou todas as listas (cada faixa acha a sua; desconhecida = a primeira). */
export type SequenceSource = SequenceFields | readonly CueList[]

const NO_SEQUENCE: SequenceFields = { sequenceFollow: false, sequenceFollowSeconds: 6, sequenceSmartFollow: true }

/** A sequência que vale para a faixa. */
export function sequenceFor(cue: Pick<Cue, 'listId'>, source: SequenceSource): SequenceFields {
  if (!Array.isArray(source)) return source as SequenceFields
  const lists = source as readonly CueList[]
  return lists.find((l) => l.id === cue.listId) ?? lists[0] ?? NO_SEQUENCE
}

/** A emenda que vale para uma faixa: a dela, ou a do roteiro quando a chave está ligada. */
export interface EffectiveFollow {
  autoFollow: boolean
  autoFollowSeconds: number
  smartFollow: boolean
}

export function effectiveFollow(cue: Cue, source: SequenceSource): EffectiveFollow {
  const settings = sequenceFor(cue, source)
  // Faixa com Repetir fica fora da sequência (ela só sai quando o operador abaixar); o hino emenda
  // normalmente, mas nunca usa a troca inteligente.
  if (!settings.sequenceFollow || cue.loop) {
    return { autoFollow: cue.autoFollow, autoFollowSeconds: cue.autoFollowSeconds, smartFollow: cue.smartFollow }
  }
  return { autoFollow: true, autoFollowSeconds: settings.sequenceFollowSeconds, smartFollow: settings.sequenceSmartFollow && cue.tag !== 'hino' }
}

/** A faixa com a emenda efetiva; sem a chave ligada, devolve o mesmo objeto. */
export function withEffectiveFollow(cue: Cue, source: SequenceSource): Cue {
  if (!sequenceFor(cue, source).sequenceFollow) return cue
  return { ...cue, ...effectiveFollow(cue, source) }
}

/** Aviso depois de "Emendar todas": quantas faixas mudaram, ou por que nenhuma mudou. */
export function applyFollowMessage(changed: number, total: number): string {
  if (changed === 1) return 'Emenda ligada em 1 faixa'
  if (changed > 1) return `Emenda ligada em ${changed} faixas`
  return total === 0 ? 'O roteiro ainda não tem faixas.' : 'Todas as faixas já emendam com estes ajustes.'
}

const seconds = (value: number): string => `${value.toLocaleString('pt-BR')} s`

/** Selo do cabeçalho do roteiro: "Em sequência (6 s)"; `null` com a chave desligada. */
export function sequenceBadge(settings: SequenceFields): string | null {
  return settings.sequenceFollow ? `Em sequência (${seconds(settings.sequenceFollowSeconds)})` : null
}

/** Texto do botão da barra do roteiro: o que o clique faz (desligado, liga; ligado, desliga, com os segundos). */
export function sequenceToggleLabel(settings: SequenceFields): string {
  return settings.sequenceFollow ? `Desligar sequência (${seconds(settings.sequenceFollowSeconds)})` : 'Tocar em sequência'
}

/** Motivo dos interruptores da faixa ficarem travados; `null` com a chave desligada. */
export function sequenceLockText(settings: SequenceFields): string | null {
  return settings.sequenceFollow ? `Pelo roteiro em sequência (${seconds(settings.sequenceFollowSeconds)})` : null
}
