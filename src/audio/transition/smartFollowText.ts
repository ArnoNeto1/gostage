import type { AnalyzedRhythm } from '../../domain/rhythm'
import type { AssetRhythm, TagId } from '../../domain/types'
import type { PlanSummary } from './planTransition'
import { median, windowMetrics, type WindowMetrics } from './rhythmWindow'

// Textos da "Troca inteligente" no editor da faixa (funções puras, testadas em tests/smartFollowText.test.ts).

/** A faixa é descrita por janelas deste tamanho (s), uma a cada este passo (s). */
const TRACK_WINDOW = 30
const TRACK_STEP = 15
/** Andamentos das janelas que ficam dentro desta razão (maior/menor) contam como um andamento só. */
const SAME_TEMPO_RATIO = 1.03

export const BEATS_CREDIT = 'Batidas por IA no próprio computador, sem internet: modelo Beat This!, da Universidade Johannes Kepler de Linz, licença MIT.'

/** A descrição da opção "Troca inteligente", no editor da faixa e na janela da Sequência. */
export const SMART_FOLLOW_DESCRIPTION = 'A que está tocando vai quase até o fim e a próxima entra do começo dela; quando dá, em cima da batida.'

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
      return `Corte na batida (a emenda é curta demais para entrar na batida), ${when}`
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
    case 'hymn-next':
      return 'A próxima é o hino: emenda comum, e ele começa do início.'
    case 'short':
      return 'Emenda comum: faixa curta demais para escolher o momento.'
  }
}

/**
 * As medidas da faixa em janelas de 30 s, uma a cada 15 s; a última acaba no fim da faixa. Com menos de
 * 30 s (ou duração inválida), uma janela só, a faixa toda. Uma reta só para a música inteira reprovaria
 * a batida de quem não toca no metrônomo.
 */
function trackWindows(rhythm: AnalyzedRhythm, duration: number): WindowMetrics[] {
  if (!(duration > TRACK_WINDOW) || !Number.isFinite(duration)) return [windowMetrics(rhythm, 0, duration)]
  const windows: WindowMetrics[] = []
  let from = 0
  for (; from + TRACK_WINDOW <= duration; from += TRACK_STEP) windows.push(windowMetrics(rhythm, from, from + TRACK_WINDOW))
  if (from - TRACK_STEP + TRACK_WINDOW < duration) windows.push(windowMetrics(rhythm, duration - TRACK_WINDOW, duration))
  return windows
}

/** O compasso mais comum das janelas (no empate, o maior). */
function commonBar(bars: number[]): number {
  let best = 0
  let bestCount = 0
  for (const bar of [4, 3, 2]) {
    const count = bars.filter((b) => b === bar).length
    if (count > bestCount) {
      best = bar
      bestCount = count
    }
  }
  return best
}

/**
 * Os BPM das janelas na oitava da mediana deles (× 2 ou ÷ 2 até ficar entre mediana/√2 e mediana·√2): a
 * janela em que o modelo marca uma batida em cada duas mede a metade do andamento, e não outro andamento.
 */
function sameOctave(bpms: number[]): number[] {
  const reference = median(bpms)
  if (!(reference > 0) || !Number.isFinite(reference)) return bpms
  return bpms.map((bpm) => {
    if (!(bpm > 0) || !Number.isFinite(bpm)) return bpm
    let folded = bpm
    while (folded < reference / Math.SQRT2) folded *= 2
    while (folded > reference * Math.SQRT2) folded /= 2
    return folded
  })
}

/**
 * A batida de uma faixa analisada, pelas janelas, com os BPM delas na mesma oitava: com batida firme em ao
 * menos metade delas, o BPM (a mediana, ou a faixa do menor ao maior se variam mais que 3%) e o compasso
 * mais comum delas; senão, com pulso em alguma, a mediana do BPM dessas; senão, sem batida clara.
 */
function describeAnalyzed(rhythm: AnalyzedRhythm, duration: number): string {
  const windows = trackWindows(rhythm, duration)
  const firm: { bpm: number; bar: number }[] = []
  const pulsing: number[] = []
  for (const m of windows) {
    if (m.bpm === null || m.confidence === 'none') continue
    pulsing.push(m.bpm)
    if (m.confidence === 'beat' && m.beatsPerBar !== null) firm.push({ bpm: m.bpm, bar: m.beatsPerBar })
  }
  if (firm.length > 0 && 2 * firm.length >= windows.length) {
    const bpms = sameOctave(firm.map((w) => w.bpm))
    const bar = commonBar(firm.map((w) => w.bar))
    const low = Math.min(...bpms)
    const high = Math.max(...bpms)
    if (high / low <= SAME_TEMPO_RATIO) return `${Math.round(median(bpms))} BPM, compasso de ${bar}.`
    return `${Math.round(low)}–${Math.round(high)} BPM, compasso de ${bar}.`
  }
  if (pulsing.length === 0) return 'Sem batida clara.'
  return `${Math.round(median(sameOctave(pulsing)))} BPM, compasso irregular.`
}

/**
 * A descrição já feita de cada análise (com a duração usada). O editor descreve as faixas a cada render
 * (cada tecla no nome, cada passo de slider); uma análise não muda depois de pronta (a nova é outro objeto).
 */
const described = new WeakMap<AnalyzedRhythm, { duration: number; text: string }>()

/** A situação da análise das batidas de uma faixa, em uma frase. */
export function describeRhythm(rhythm: AssetRhythm | null | undefined, duration: number): string {
  if (!rhythm) return 'Esperando a análise das batidas (roda no modo edição, com tudo em silêncio).'
  if (rhythm.status === 'skipped') return 'Longa demais para a análise das batidas.'
  if (rhythm.status === 'failed') return 'Não deu para analisar as batidas desta música.'
  const cached = described.get(rhythm)
  if (cached !== undefined && cached.duration === duration) return cached.text
  const text = describeAnalyzed(rhythm, duration)
  described.set(rhythm, { duration, text })
  return text
}
