import { isPreviewId } from '../audio/decisions'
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

type TopChannel = LowerState & Pick<ChannelInfo, 'cueId'>

/**
 * O botão do topo e o F. Só as faixas do roteiro contam (a prévia do fone fica de fora). Com alguma tocando
 * ou carregando a 100% (`lowered` nulo), é Abaixar tudo: a sala silencia primeiro. Só quando todas as que
 * tocam já estão abaixadas vira Subir tudo. Fade e pausa à mão não contam como "a 100%".
 */
export function topLowerButton(channels: readonly TopChannel[]): TopLowerButtonState {
  const script = channels.filter((c) => !isPreviewId(c.cueId))
  const atFull = script.some((c) => (c.status === 'playing' || c.status === 'loading') && c.lowered === null)
  const raisable = script.filter(canRaise).length
  return !atFull && raisable > 0
    ? { action: 'raise', label: 'Subir tudo', raisable }
    : { action: 'lower', label: 'Abaixar tudo', raisable: 0 }
}

/** A dica do Abaixar tudo: o que as músicas fazem no jeito escolhido nos Ajustes. */
export function lowerModeHint(mode: LowerMode): string {
  if (mode === 'fundo') return 'Músicas abaixam e continuam'
  return mode === 'mudo' ? 'Músicas silenciam e continuam' : 'Músicas silenciam e pausam'
}

/** As três opções de "O botão Abaixar", nos Ajustes. */
export const LOWER_MODE_OPTIONS: ReadonlyArray<readonly [LowerMode, string]> = [
  ['fundo', 'Desce até um fundo baixo e a música continua'],
  ['mudo', 'Desce até o silêncio e a música continua'],
  ['pausa', 'Desce até o silêncio e pausa'],
]

/** O "Volume do fundo" só vale com a primeira opção. */
export const showLowerLevel = (mode: LowerMode): boolean => mode === 'fundo'
