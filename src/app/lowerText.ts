import type { ChannelInfo } from '../audio/types'
import type { LowerMode } from '../domain/types'

// Textos e regras do Abaixar/Subir na interface (funções puras, testadas em tests/lowerUi.test.ts).
// `lowered` sozinho não diz o estado da faixa: `lowered: 'pausa'` ainda toca durante a descida, e uma
// faixa abaixada que sai por fade do operador continua com `lowered`, mas o Subir não age nela.
// Por isso tudo aqui olha `status` junto.

type LowerState = Pick<ChannelInfo, 'status' | 'lowered'>

/** O Subir age: a faixa está abaixada e toca ou está pausada (não sai por fade nem está parando). */
export const canRaise = (channel: LowerState): boolean =>
  channel.lowered !== null && (channel.status === 'playing' || channel.status === 'paused')

export interface LowerButtonState {
  action: 'lower' | 'raise'
  label: string
  /** Abaixada e já saindo por fade: nem Abaixar nem Subir fazem sentido. */
  disabled: boolean
}

/** O botão Abaixar da faixa: vira Subir quando ela está abaixada. */
export function lowerButton(channel: LowerState): LowerButtonState {
  if (canRaise(channel)) return { action: 'raise', label: 'Subir', disabled: false }
  return { action: 'lower', label: 'Abaixar', disabled: channel.lowered !== null }
}

/** Texto da linha da faixa abaixada; `null` = o texto de estado de sempre. */
export function lowerLine(channel: LowerState): string | null {
  const { lowered, status } = channel
  if (lowered === null) return null
  if (lowered === 'pausa') {
    if (status === 'paused') return 'pausada pelo Abaixar'
    return status === 'playing' ? 'abaixando…' : null
  }
  if (status !== 'playing') return null
  return lowered === 'fundo' ? 'abaixada (fundo)' : 'abaixada (muda)'
}

export interface TopLowerButtonState {
  action: 'lower' | 'raise'
  label: string
  /** Quantas faixas o Subir tudo vai subir. */
  raisable: number
}

/** O botão do topo: Subir tudo com alguma faixa que pode subir; senão, Abaixar tudo. */
export function topLowerButton(channels: readonly LowerState[]): TopLowerButtonState {
  const raisable = channels.filter(canRaise).length
  return raisable > 0
    ? { action: 'raise', label: 'Subir tudo', raisable }
    : { action: 'lower', label: 'Abaixar tudo', raisable: 0 }
}

/** As três opções de "O botão Abaixar", nos Ajustes. */
export const LOWER_MODE_OPTIONS: ReadonlyArray<readonly [LowerMode, string]> = [
  ['fundo', 'Desce até um fundo baixo e a música continua'],
  ['mudo', 'Desce até o silêncio e a música continua'],
  ['pausa', 'Desce até o silêncio e pausa'],
]

/** O "Volume do fundo" só vale com a primeira opção. */
export const showLowerLevel = (mode: LowerMode): boolean => mode === 'fundo'
