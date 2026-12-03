import { formatDuration } from './time'

export type CountdownTone = 'normal' | 'warn' | 'urgent' | 'loop' | 'unknown'

/** Faixas de alerta do contador regressivo (s). */
export const COUNTDOWN_WARN = 30
export const COUNTDOWN_URGENT = 10

/**
 * Cor do contador: branco; amarelo abaixo de 30 s; vermelho pulsante abaixo de 10 s.
 * Uma cue em loop não alarma (o "fim" dela é só o giro do loop).
 */
export function countdownTone(remaining: number, loop: boolean): CountdownTone {
  if (loop) return 'loop'
  if (!Number.isFinite(remaining)) return 'unknown'
  if (remaining < COUNTDOWN_URGENT) return 'urgent'
  if (remaining < COUNTDOWN_WARN) return 'warn'
  return 'normal'
}

/** `-m:ss`; com décimos nos últimos 10 s. Duração desconhecida vira `--:--`. */
export function formatCountdown(remaining: number): string {
  if (!Number.isFinite(remaining)) return '--:--'
  return `-${formatDuration(remaining, { tenths: remaining < COUNTDOWN_URGENT })}`
}
