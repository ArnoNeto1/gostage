import { describe, expect, it } from 'vitest'
import {
  ALIGN_TOLERANCE,
  alignStep,
  NUDGE_AFTER_EXIT,
  NUDGE_RATE,
  PLAY_LEAD,
  SCHEDULE_LEAD,
  SEEK_CUTOFF,
  SEEK_LEAD,
  SEEK_THRESHOLD,
  type AlignInput,
} from '../src/audio/beatAlign'

/**
 * A troca sai de A em 40 s e B entra em 2 s: B deveria estar em `aPosition − 38`. Com A em 38 s, o
 * alvo é 0 e a defasagem é a própria posição de B (conta exata, sem arredondamento).
 */
const step = (aPosition: number, bPosition: number, more: Partial<AlignInput> = {}) =>
  alignStep({ aPosition, bPosition, exitAt: 40, startAt: 2, bSeeking: false, rate: 1, ...more })

describe('números do alinhamento (protótipo da Tarefa 1)', () => {
  it('busca acima de 80 ms, 60 ms à frente; empurrão de 10%; tolerância de 8 ms; agenda 45 ms antes; play() 30 ms antes', () => {
    expect(SEEK_THRESHOLD).toBe(0.08)
    expect(SEEK_LEAD).toBe(0.06)
    expect(NUDGE_RATE).toBe(0.1)
    expect(ALIGN_TOLERANCE).toBe(0.008)
    expect(NUDGE_AFTER_EXIT).toBe(1)
    expect(SCHEDULE_LEAD).toBe(0.045)
    expect(SEEK_CUTOFF).toBe(0.4)
    expect(PLAY_LEAD).toBe(0.03)
  })
})

describe('alignStep', () => {
  it('1 s depois do ponto da troca: acabou, mesmo desalinhada, buscando ou empurrada', () => {
    expect(step(41, 3.5)).toEqual({ kind: 'done' })
    expect(step(41, 3.5, { bSeeking: true, rate: 0.9 })).toEqual({ kind: 'done' })
    expect(step(40.99, 3.5)).toEqual({ kind: 'rate', rate: 0.9 })
  })

  it('busca em andamento: espera, mesmo longe', () => {
    expect(step(38, 0.5, { bSeeking: true })).toEqual({ kind: 'wait' })
  })

  it('longe (mais de 80 ms) e antes de exitAt − 0,4: busca o alvo + 60 ms, adiantada ou atrasada', () => {
    expect(step(38, 0.09)).toEqual({ kind: 'seek', to: SEEK_LEAD })
    const behind = step(39, 0.5) // alvo 1: 0,5 s atrasada
    expect(behind.kind).toBe('seek')
    expect(behind.kind === 'seek' && behind.to).toBeCloseTo(1.06, 9)
    const late = step(39.5, 2) // alvo 1,5: ainda dá para buscar
    expect(late.kind === 'seek' && late.to).toBeCloseTo(1.56, 9)
  })

  it('exatamente 80 ms não busca: empurra', () => {
    expect(step(38, 0.08)).toEqual({ kind: 'rate', rate: 0.9 })
    expect(step(38, -0.08)).toEqual({ kind: 'rate', rate: 1.1 })
  })

  it('a partir de exitAt − 0,4 não busca mais, mesmo longe: só empurra', () => {
    expect(step(39.6, 2.1)).toEqual({ kind: 'rate', rate: 0.9 })
    expect(step(40.5, 2)).toEqual({ kind: 'rate', rate: 1.1 })
  })

  it('fora da tolerância (mais de 8 ms): 0,9 com B adiantada, 1,1 com B atrasada', () => {
    expect(step(38, 0.05)).toEqual({ kind: 'rate', rate: 0.9 })
    expect(step(38, -0.05)).toEqual({ kind: 'rate', rate: 1.1 })
    expect(step(38, 0.009)).toEqual({ kind: 'rate', rate: 0.9 })
    expect(step(38, -0.009)).toEqual({ kind: 'rate', rate: 1.1 })
  })

  it('alinhada (até 8 ms): a velocidade volta a 1; antes do ponto espera, depois acaba', () => {
    expect(step(38, 0.008, { rate: 0.9 })).toEqual({ kind: 'rate', rate: 1 })
    expect(step(38, -0.008, { rate: 1.1 })).toEqual({ kind: 'rate', rate: 1 })
    expect(step(38, 0.008)).toEqual({ kind: 'wait' })
    expect(step(39.99, 1.99)).toEqual({ kind: 'wait' })
    expect(step(40, 2)).toEqual({ kind: 'done' })
    expect(step(40, 2.005, { rate: 1.1 })).toEqual({ kind: 'rate', rate: 1 })
  })
})

/**
 * Com o andamento igualado, B toca a 1,05 (a velocidade base): a cada segundo de A, o alvo anda 1,05 s.
 * Com A em 39 s, o alvo é 2 − 1,05 = 0,95.
 */
const fast = (aPosition: number, bPosition: number, more: Partial<AlignInput> = {}) =>
  step(aPosition, bPosition, { baseRate: 1.05, rate: 1.05, ...more })

describe('alignStep com a velocidade base (andamento igualado)', () => {
  it('o alvo anda na velocidade base: alinhada nele, espera; no ponto, acaba', () => {
    expect(fast(39, 0.95)).toEqual({ kind: 'wait' })
    expect(fast(39.5, 1.475)).toEqual({ kind: 'wait' })
    expect(fast(40, 2)).toEqual({ kind: 'done' })
    expect(fast(41, 3.5)).toEqual({ kind: 'done' })
  })

  it('o empurrão multiplica a base: 1,05·0,9 adiantada, 1,05·1,1 atrasada', () => {
    expect(fast(39, 1)).toEqual({ kind: 'rate', rate: expect.closeTo(1.05 * 0.9, 12) })
    expect(fast(39, 0.9)).toEqual({ kind: 'rate', rate: expect.closeTo(1.05 * 1.1, 12) })
  })

  it('alinhada: a velocidade volta à base, não a 1', () => {
    expect(fast(39, 0.95, { rate: 1.05 * 0.9 })).toEqual({ kind: 'rate', rate: 1.05 })
    expect(fast(39, 0.95, { rate: 1 })).toEqual({ kind: 'rate', rate: 1.05 })
    expect(fast(40, 2, { rate: 1.05 * 1.1 })).toEqual({ kind: 'rate', rate: 1.05 })
  })

  it('longe: busca o alvo, à frente o tanto que ele anda durante a busca (60 ms a 1,05)', () => {
    const far = fast(38.5, 0.2) // alvo 0,425: 225 ms atrasada
    expect(far.kind).toBe('seek')
    expect(far.kind === 'seek' && far.to).toBeCloseTo(0.425 + 0.06 * 1.05, 9)
  })

  it('sem velocidade base, vale 1 (como antes do andamento igualado)', () => {
    expect(step(39, 1)).toEqual({ kind: 'wait' })
    expect(step(39, 1, { baseRate: 1 })).toEqual({ kind: 'wait' })
  })
})
