import { describe, expect, it } from 'vitest'
import { countdownTone, formatCountdown } from '../src/lib/countdown'

describe('contador regressivo', () => {
  it('branco; amarelo abaixo de 30 s; vermelho abaixo de 10 s', () => {
    expect(countdownTone(95, false)).toBe('normal')
    expect(countdownTone(30, false)).toBe('normal')
    expect(countdownTone(29.9, false)).toBe('warn')
    expect(countdownTone(10, false)).toBe('warn')
    expect(countdownTone(9.9, false)).toBe('urgent')
    expect(countdownTone(0, false)).toBe('urgent')
  })

  it('cue em loop não alarma; duração desconhecida fica neutra', () => {
    expect(countdownTone(3, true)).toBe('loop')
    expect(countdownTone(Number.POSITIVE_INFINITY, false)).toBe('unknown')
  })

  it('mostra décimos só nos últimos 10 s', () => {
    expect(formatCountdown(125)).toBe('-2:05')
    expect(formatCountdown(10)).toBe('-0:10')
    expect(formatCountdown(9.46)).toBe('-0:09.4')
    expect(formatCountdown(Number.POSITIVE_INFINITY)).toBe('--:--')
  })
})
