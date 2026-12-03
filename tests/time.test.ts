import { describe, expect, it } from 'vitest'
import { formatClock, formatDuration, parseTime } from '../src/lib/time'

describe('formatClock', () => {
  it('HH:MM:SS com zeros à esquerda', () => {
    expect(formatClock(new Date(2026, 11, 2, 9, 5, 7))).toBe('09:05:07')
    expect(formatClock(new Date(2026, 11, 2, 23, 59, 59))).toBe('23:59:59')
  })
})

describe('formatDuration', () => {
  it('m:ss e h:mm:ss', () => {
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(3725)).toBe('1:02:05')
  })

  it('décimos sem arredondar para cima', () => {
    expect(formatDuration(83.46, { tenths: true })).toBe('1:23.4')
    expect(formatDuration(9.99, { tenths: true })).toBe('0:09.9')
  })

  it('NaN, negativos e Infinity viram 0', () => {
    expect(formatDuration(Number.NaN)).toBe('0:00')
    expect(formatDuration(-3)).toBe('0:00')
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0:00')
  })
})

describe('parseTime', () => {
  it('aceita ss, m:ss, m:ss.d, h:mm:ss e vírgula decimal', () => {
    expect(parseTime('83')).toBe(83)
    expect(parseTime('1:23')).toBe(83)
    expect(parseTime('1:23.5')).toBe(83.5)
    expect(parseTime('1:23,5')).toBe(83.5)
    expect(parseTime('1:02:03')).toBe(3723)
    expect(parseTime('  0:05 ')).toBe(5)
  })

  it('rejeita texto inválido', () => {
    expect(parseTime('')).toBeNull()
    expect(parseTime('abc')).toBeNull()
    expect(parseTime('1:75')).toBeNull()
    expect(parseTime('1:60:00')).toBeNull()
    expect(parseTime('1:2:3:4')).toBeNull()
    expect(parseTime('-5')).toBeNull()
    expect(parseTime('1.5:00')).toBeNull()
  })
})
