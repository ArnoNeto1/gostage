import type { AssetRhythm, TagId } from '../../domain/types'
import { windowMetrics } from './rhythmWindow'

// Textos da "Troca inteligente" no editor da faixa (funções puras, testadas em tests/smartFollowText.test.ts).

export const BEATS_CREDIT = 'Batidas por IA no próprio computador, sem internet: modelo Beat This!, da Universidade Johannes Kepler de Linz, licença MIT.'

export interface SmartFollowConditions {
  /** Está dentro do app de Windows. */
  desktop: boolean
  /** O WebView2 Runtime entrega buffers compartilhados. */
  sharedBuffers: boolean
  /** Por que a fila de análise não roda neste computador; `null` = roda. */
  unavailable: string | null
  tag: TagId
}

/** Por que a opção não pode ser ligada (o primeiro motivo que vale); `null` = pode. */
export function smartFollowBlock(c: SmartFollowConditions): string | null {
  if (!c.desktop) return 'Disponível no app de Windows'
  if (!c.sharedBuffers) return 'Atualize o WebView2 Runtime para usar a troca inteligente'
  if (c.unavailable) return c.unavailable
  if (c.tag === 'hino') return 'O hino toca sempre até o fim.'
  return null
}

/** A situação da análise das batidas de uma faixa, em uma frase. */
export function describeRhythm(rhythm: AssetRhythm | null | undefined, duration: number): string {
  if (!rhythm) return 'Esperando a análise das batidas (roda no modo edição, com tudo em silêncio).'
  if (rhythm.status === 'skipped') return 'Longa demais para a análise das batidas.'
  if (rhythm.status === 'failed') return 'Não deu para analisar as batidas desta música.'
  const m = windowMetrics(rhythm, 0, duration)
  if (m.confidence === 'none' || m.bpm === null) return 'Sem batida clara.'
  const bpm = Math.round(m.bpm)
  return m.confidence === 'beat' && m.beatsPerBar ? `${bpm} BPM, compasso de ${m.beatsPerBar}.` : `${bpm} BPM, compasso irregular.`
}
