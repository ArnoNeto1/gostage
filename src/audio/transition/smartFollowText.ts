import type { AssetRhythm, TagId } from '../../domain/types'
import type { PlanSummary } from './planTransition'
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

/** Número arredondado para o texto ('?' se não medido). */
function rounded(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '?' : String(Math.round(value))
}

/** O que a troca inteligente vai fazer com a próxima faixa, em uma frase (o motivo diz o jeito). */
export function describePlan(summary: PlanSummary): string {
  const when = `começa ~${rounded(summary.secondsBeforeEnd)} s antes do fim.`
  switch (summary.reason) {
    case 'match':
      return summary.rate === 1
        ? `Na batida: ${rounded(summary.bpmA)} → ${rounded(summary.bpmB)} BPM, ${when}`
        : `Na batida: ${rounded(summary.bpmA)} → ${rounded(summary.bpmB)} BPM (a próxima acompanha o andamento durante a troca), ${when}`
    case 'meter':
      return `Corte na batida (compassos diferentes), ${when}`
    case 'tempo':
      return `Corte na batida (andamentos diferentes: ${rounded(summary.bpmA)} e ${rounded(summary.bpmB)} BPM), ${when}`
    case 'drift':
      return `Corte na batida (a emenda é mais curta que um compasso), ${when}`
    case 'unsteady':
      return `Corte na batida (sem trecho de batida firme para a troca longa), ${when}`
    case 'no-beat-a':
      return `Suave na frase: esta música não tem batida clara, ${when}`
    case 'no-beat-b':
      return `Suave na frase: a próxima não tem batida clara, ${when}`
    case 'no-beat-both':
      return `Suave na frase: nenhuma das duas tem batida clara, ${when}`
    case 'unaligned':
      return `Suave na frase, ${when}`
    case 'pending-a':
      return 'Emenda comum até terminar a análise das batidas desta música.'
    case 'pending-b':
      return 'Emenda comum até terminar a análise das batidas da próxima.'
    case 'failed-a':
      return 'Emenda comum: não deu para analisar as batidas desta música.'
    case 'failed-b':
      return 'Emenda comum: não deu para analisar as batidas da próxima.'
    case 'hymn':
      return 'O hino toca sempre até o fim: emenda comum.'
    case 'short':
      return 'Emenda comum: faixa curta demais para escolher o momento.'
    case 'no-exit':
      return 'Emenda comum: sem fim de frase nem pausa perto do fim.'
  }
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
