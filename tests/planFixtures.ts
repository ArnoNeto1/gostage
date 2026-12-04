import { expect } from 'vitest'
import { PREROLL_SECONDS } from '../src/audio/followPlan'
import { musicEnd } from '../src/audio/transition/energy'
import { planTransition, type TransitionSide } from '../src/audio/transition/planTransition'
import type { AnalyzedRhythm } from '../src/domain/rhythm'
import type { AssetRhythm, AssetWaveform } from '../src/domain/types'
import { gridRhythm, waveformOf, type LevelSegment } from './rhythmFixtures'

// Faixas e conferência comuns aos testes do planejador (tests/planTransition.test.ts e
// tests/planTransitionLocal.test.ts): faixas de 120 s e N = 8 s.

export const DURATION = 120
export const N = 8
export const STEADY: LevelSegment[] = [{ to: DURATION, db: -12 }]

export function side(cueId: string, rhythm: AssetRhythm, waveform: AssetWaveform, extra: Partial<TransitionSide> = {}): TransitionSide {
  const region = { regionStart: 0, regionEnd: waveform.duration, trimmedIn: false, trimmedOut: false }
  return { cueId, rhythm, waveform, ...region, tag: 'fundo', ...extra }
}

/** Batidas regulares de 0,5 s até o fim, com tempo forte a cada compasso. */
export function steadyBeats(bpm: number, beatsPerBar = 4): AnalyzedRhythm {
  return gridRhythm({ bpm, beatsPerBar, from: 0.5, to: DURATION - 0.5 })
}

/** Música com bateria. */
export function rock(cueId: string, bpm: number, beatsPerBar = 4, levels = STEADY, extra: Partial<TransitionSide> = {}): TransitionSide {
  return side(cueId, steadyBeats(bpm, beatsPerBar), waveformOf(DURATION, levels), extra)
}

/** Planeja e confere as invariantes que valem em qualquer caso (nunca depois do ponto de hoje, sem NaN). */
export function planChecked(a: TransitionSide, b: TransitionSide, n = N, aligned?: boolean): ReturnType<typeof planTransition> {
  const result = planTransition(a, b, n, aligned)
  const { plan, summary } = result
  for (const value of [summary.bpmA, summary.bpmB, summary.secondsBeforeEnd]) {
    if (value !== null) expect(Number.isFinite(value)).toBe(true)
  }
  expect(plan === null).toBe(summary.kind === 'plain')
  if (plan === null) {
    expect(summary.secondsBeforeEnd).toBeNull()
    expect(summary.rate).toBe(1)
    return result
  }
  expect(plan.kind).toBe(summary.kind)
  expect(plan.nextCueId).toBe(b.cueId)
  for (const value of [plan.exitAt, plan.crossfade, plan.startAt, plan.preroll]) expect(Number.isFinite(value)).toBe(true)
  if (!a.waveform) throw new Error('plano sem a forma de onda de A')
  const endA = a.trimmedOut ? a.regionEnd : musicEnd(a.waveform, a.regionStart, a.regionEnd)
  const todayPoint = endA - Math.min(n, (endA - a.regionStart) / 2)
  expect(plan.exitAt).toBeGreaterThanOrEqual(a.regionStart)
  expect(plan.exitAt).toBeLessThanOrEqual(todayPoint)
  expect(todayPoint).toBeLessThanOrEqual(a.regionEnd - Math.min(n, (a.regionEnd - a.regionStart) / 2))
  expect(plan.crossfade).toBeGreaterThan(0)
  expect(plan.exitAt + plan.crossfade).toBeLessThanOrEqual(a.regionEnd)
  expect(plan.startAt).toBeGreaterThanOrEqual(b.regionStart)
  expect(plan.startAt).toBeLessThan(b.regionEnd)
  // A próxima dura a troca inteira (sem buraco no fim da troca), também na velocidade dela.
  expect(plan.startAt + plan.crossfade).toBeLessThanOrEqual(b.regionEnd)
  expect(plan.startAt + plan.crossfade * plan.rate).toBeLessThanOrEqual(b.regionEnd)
  expect(plan.preroll).toBe(plan.kind === 'phrase' ? 0 : PREROLL_SECONDS)
  expect(summary.secondsBeforeEnd).toBe(a.regionEnd - plan.exitAt)
  // Só na batida a próxima acompanha o andamento (até 8%), e só quando sem isso as batidas se afastariam
  // mais que 30 ms até o fim da troca; nos outros jeitos, a velocidade normal.
  if (plan.kind === 'beat' && plan.rate !== 1) {
    expect(Math.abs(plan.rate - 1)).toBeLessThanOrEqual(0.08)
    expect(Math.abs(plan.rate - 1) * plan.crossfade).toBeGreaterThan(0.03)
  } else {
    expect(plan.rate).toBe(1)
  }
  expect(summary.rate).toBe(plan.rate)
  return result
}
