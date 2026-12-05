import type { ChannelInfo, VampState } from '../../audio/types'
import type { Cue } from '../../domain/types'

// Textos do ao vivo que mudam com o estado (funções puras, testadas em tests/vampLive.test.ts): o botão TOCAR e o
// Repetir trecho na linha do roteiro.

export interface GoButtonState {
  /** Áudio ativo. */
  ready: boolean
  /** Há uma faixa selecionada para o próximo TOCAR (`index` é a posição dela). */
  hasCue: boolean
  index: number
  total: number
  /** Repetir trecho nas faixas que tocam (`liveVampState`). */
  vamp: VampState
}

export interface GoButtonText {
  /** O texto grande: o que o próximo toque faz. */
  action: string
  /** A linha de cima, ao lado: a próxima faixa ou o que está acontecendo. */
  caption: string
  enabled: boolean
}

function nextCaption({ ready, hasCue, index, total }: GoButtonState): string {
  if (!ready) return 'Ative o áudio para começar'
  if (hasCue) return `Próxima: faixa ${String(index + 1).padStart(2, '0')} de ${total}`
  return total > 0 ? 'Fim do roteiro' : 'Roteiro vazio'
}

/**
 * O botão TOCAR. Com uma faixa repetindo o trecho, o toque sai da repetição: SAIR DA REPETIÇÃO (ligado mesmo sem
 * próxima faixa). Saindo (depois do toque), a linha diz que ela sai no fim do trecho e o toque seguinte já toca a
 * próxima. Depois da saída, o normal.
 */
export function goButtonText(state: GoButtonState): GoButtonText {
  const caption = nextCaption(state)
  if (!state.ready) return { action: 'TOCAR', caption, enabled: false }
  if (state.vamp === 'repeating') return { action: 'SAIR DA REPETIÇÃO', caption, enabled: true }
  if (state.vamp === 'exiting') return { action: 'TOCAR', caption: 'Saindo no fim do trecho…', enabled: state.hasCue }
  return { action: 'TOCAR', caption, enabled: state.hasCue }
}

/** Selo da faixa com trecho, na linha do roteiro. */
export const vampBadge = (cue: Pick<Cue, 'vamp'>): string | null => (cue.vamp ? 'Trecho' : null)

/**
 * No lugar do contador regressivo do disparo (linha e "Tocando agora"): enquanto ele repete o trecho, a nota
 * (o fim só chega depois do TOCAR, e o contador pularia para trás a cada volta); saindo ou sem trecho, `null`:
 * o contador volta.
 */
export const countdownSlot = (channel: Pick<ChannelInfo, 'vamp'> | null): string | null =>
  channel?.vamp === 'repeating' ? 'repetindo trecho' : null
