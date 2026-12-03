import { MICRO_FADE } from './constants'

/** Subconjunto de AudioParam usado pelas rampas (permite testar sem Web Audio). */
export interface RampableParam {
  readonly value: number
  cancelScheduledValues(cancelTime: number): unknown
  setValueAtTime(value: number, startTime: number): unknown
  linearRampToValueAtTime(value: number, endTime: number): unknown
}

/**
 * Muda um ganho que JÁ ESTÁ SOANDO sem estalo:
 * `cancelScheduledValues(now)` → `setValueAtTime(valorAtual, now)` → `linearRampToValueAtTime(alvo, now + dur)`.
 * A duração nunca fica abaixo de `minDuration` (20 ms por padrão) — nem num "stop imediato".
 * @returns instante (relógio do AudioContext) em que a rampa termina.
 */
export function rampTo(
  param: RampableParam,
  target: number,
  duration: number,
  now: number,
  minDuration: number = MICRO_FADE,
): number {
  const safeTarget = Number.isFinite(target) ? Math.max(0, target) : 0
  const dur = Math.max(Number.isFinite(duration) ? duration : 0, minDuration)
  const current = param.value
  param.cancelScheduledValues(now)
  param.setValueAtTime(current, now)
  param.linearRampToValueAtTime(safeTarget, now + dur)
  return now + dur
}

/** Define um valor na hora. SOMENTE para nós que ainda não estão soando (antes do play/start). */
export function primeParam(param: RampableParam, value: number, now: number): void {
  param.cancelScheduledValues(now)
  param.setValueAtTime(value, now)
}
