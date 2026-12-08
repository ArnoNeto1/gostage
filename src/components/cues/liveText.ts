import type { ChannelInfo, VampState } from '../../audio/types'
import type { Cue } from '../../domain/types'
import type { PendingWaitView } from '../../store/stepStore'

// Textos do ao vivo que mudam com o estado (funções puras, testadas em tests/vampLive.test.ts): o botão TOCAR e o
// Repetir trecho na linha do roteiro.

export interface GoButtonState {
  /** Áudio ativo. */
  ready: boolean
  /** Há uma faixa selecionada para o próximo TOCAR (`index` é a posição dela). */
  hasCue: boolean
  index: number
  total: number
  /** A linha selecionada é música ou passo (muda só a legenda). Sem isso, música. */
  kind?: 'music' | 'step'
  /** Repetir trecho nas faixas que tocam (`liveVampState`). */
  vamp: VampState
  /** Com mais de uma lista, o nome da lista da aba aberta: a legenda começa por ele. */
  listName?: string
}

export interface GoButtonText {
  /** O texto grande: o que o próximo toque faz. */
  action: string
  /** A linha de cima, ao lado: a próxima faixa ou o que está acontecendo. */
  caption: string
  enabled: boolean
}

function nextCaption({ ready, hasCue, index, total, kind, listName }: GoButtonState): string {
  if (!ready) return 'Ative o áudio para começar'
  const from = listName ? `${listName} · ` : ''
  if (hasCue) return `${from}Próxima: ${kind === 'step' ? 'passo' : 'faixa'} ${String(index + 1).padStart(2, '0')} de ${total}`
  return `${from}${total > 0 ? 'Fim do roteiro' : 'Roteiro vazio'}`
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

/** Segundos que faltam para `fireAt`, arredondados para cima e nunca menos de 0. */
const remaining = (fireAt: number | null, now: number): number =>
  fireAt === null ? 0 : Math.max(0, Math.ceil((fireAt - now) / 1000))

const secondsBr = (value: number): string => String(value).replace('.', ',')

/** Na linha da Esperar enquanto a espera está armada. `now` em ms (performance.now). */
export function waitLineText(view: PendingWaitView, now: number): string {
  if (view.phase === 'end') return `Espera «${view.aboveName}» acabar`
  return `Esperando: faltam ${remaining(view.fireAt, now)} s`
}

/** Na linha que vai tocar sozinha e no TOCAR. */
export function waitTargetText(view: PendingWaitView, now: number): string {
  if (view.phase === 'end') return `Toca ${secondsBr(view.seconds)} s depois que «${view.aboveName}» acabar`
  return `Toca sozinha em ${remaining(view.fireAt, now)} s`
}
