import type { AnalyzedRhythm } from '../../domain/rhythm'
import type { AssetWaveform } from '../../domain/types'
import { energyChangeDb, musicStart } from './energy'

// Ponto de saída em fim de frase: entre os tempos fortes, prefere o que tem virada de energia e
// cai em múltiplos de 8 e 4 compassos (a música anda em frases de 4 e 8 compassos).

const MIN_SCORE = 3
const TIE_DB = 0.5
const BONUS_8 = 3
const BONUS_4 = 1.5

/**
 * Melhor tempo forte de `from` a `to` para sair da faixa, perto de `target`; `null` sem tempo forte. Os
 * candidatos vêm de `downbeats` (padrão: os tempos fortes do modelo; o planejador passa só os da fase da
 * janela do fim), mas os compassos contam sempre dos tempos fortes do modelo: o filtro da fase, estendido
 * para longe da janela, tiraria o começo da música e mudaria a âncora.
 */
export function phraseExit(
  rhythm: AnalyzedRhythm,
  waveform: AssetWaveform,
  from: number,
  to: number,
  target: number,
  barSeconds: number,
  downbeats: Float32Array = rhythm.downbeats,
): number | null {
  const candidates: number[] = []
  for (const d of downbeats) if (d >= from && d <= to) candidates.push(d)
  if (candidates.length === 0) return null
  // Compassos contados do primeiro tempo forte na música (batidas espúrias podem cair no silêncio inicial).
  const musicBegin = musicStart(waveform, 0, waveform.duration) - 0.05
  const anchor = rhythm.downbeats.find((d) => d >= musicBegin) ?? rhythm.downbeats[0] ?? 0
  const valid = barSeconds > 0
  const scored = candidates.map((time) => {
    const index = valid ? Math.round((time - anchor) / barSeconds) : 1
    const bonus = index % 8 === 0 ? BONUS_8 : index % 4 === 0 ? BONUS_4 : 0
    const score = valid ? Math.abs(energyChangeDb(waveform, time, 2 * barSeconds)) + bonus : 0
    return { time, index, score }
  })
  const closest = (list: typeof scored): number | null => {
    let best: (typeof scored)[number] | undefined
    for (const c of list) if (!best || Math.abs(c.time - target) < Math.abs(best.time - target)) best = c
    return best ? best.time : null
  }
  const top = Math.max(...scored.map((c) => c.score))
  if (top >= MIN_SCORE) return closest(scored.filter((c) => c.score >= top - TIE_DB))
  const onFour = scored.filter((c) => c.index % 4 === 0)
  return closest(onFour.length > 0 ? onFour : scored)
}
