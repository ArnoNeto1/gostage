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
  return rampParam(param, safeTarget, duration, now, minDuration)
}

/**
 * A mesma rampa de `rampTo`, para parâmetros que não são volume e podem ser negativos (ex.: o ganho
 * em dB de um filtro do equalizador). Alvo que não é número finito: fica no valor atual.
 * @returns instante (relógio do AudioContext) em que a rampa termina.
 */
export function rampParam(
  param: RampableParam,
  target: number,
  duration: number,
  now: number,
  minDuration: number = MICRO_FADE,
): number {
  const dur = Math.max(Number.isFinite(duration) ? duration : 0, minDuration)
  const current = param.value
  param.cancelScheduledValues(now)
  param.setValueAtTime(current, now)
  param.linearRampToValueAtTime(Number.isFinite(target) ? target : current, now + dur)
  return now + dur
}

export type RampCurve = 'linear' | 'equalPower'

/** Retas que formam a curva de potência constante (erro da aproximação < 0,2%). */
const EQUAL_POWER_STEPS = 16

/**
 * Como `rampTo`, mas com curva de potência constante (seno ao subir, cosseno ao descer): numa
 * transição cruzada, a faixa que sobe e a que desce somam sempre a mesma potência, sem o "buraco"
 * de volume no meio da rampa linear (−3 dB). Feita de pequenas retas, então cancelar no meio
 * continua sem estalo, do mesmo jeito que `rampTo`.
 * @returns instante (relógio do AudioContext) em que a rampa termina.
 */
export function rampEqualPower(param: RampableParam, target: number, duration: number, now: number): number {
  const safeTarget = Number.isFinite(target) ? Math.max(0, target) : 0
  const dur = Math.max(Number.isFinite(duration) ? duration : 0, MICRO_FADE)
  const from = param.value
  param.cancelScheduledValues(now)
  param.setValueAtTime(from, now)
  const rising = safeTarget >= from
  for (let i = 1; i <= EQUAL_POWER_STEPS; i++) {
    const x = i / EQUAL_POWER_STEPS
    const shape = rising ? Math.sin((x * Math.PI) / 2) : 1 - Math.cos((x * Math.PI) / 2)
    const value = i === EQUAL_POWER_STEPS ? safeTarget : from + (safeTarget - from) * shape
    param.linearRampToValueAtTime(value, now + dur * x)
  }
  return now + dur
}

/** Rampa com a curva pedida (linear para fades comuns; potência constante para transições cruzadas). */
export function rampWith(curve: RampCurve, param: RampableParam, target: number, duration: number, now: number): number {
  return curve === 'equalPower' ? rampEqualPower(param, target, duration, now) : rampTo(param, target, duration, now)
}

/**
 * Como `rampWith`, mas a rampa só começa em `at` (relógio do AudioContext; passado ou inválido = agora).
 * Até lá, o ganho fica parado no valor de agora: cancelar só a partir de `at` cortaria no meio uma
 * rampa em andamento, e o ganho saltaria de volta ao valor do começo dela.
 * @returns instante (relógio do AudioContext) em que a rampa termina.
 */
export function rampWithAt(
  curve: RampCurve,
  param: RampableParam,
  target: number,
  duration: number,
  now: number,
  at: number,
): number {
  if (!(at > now)) return rampWith(curve, param, target, duration, now)
  param.cancelScheduledValues(now)
  param.setValueAtTime(param.value, now)
  return rampWith(curve, param, target, duration, at)
}

/**
 * Fim de uma voz que acaba sozinha em `end` (relógio do AudioContext): rampa de 20 ms até 0
 * terminando nele, agendada logo depois do ataque (de 0 a 1, de `start` a `attackEnd`). Assim um
 * corte que não cai num silêncio não estala. Se o trecho acaba antes do ataque terminar, o ataque
 * para no nível em que estiver e desce dali: a voz nunca é cortada no alto.
 * SOMENTE para nós que ainda não estão soando (antes do start).
 */
export function scheduleEndRamp(param: RampableParam, start: number, attackEnd: number, end: number): void {
  const rampStart = Math.max(start, end - MICRO_FADE)
  if (rampStart >= attackEnd) {
    param.setValueAtTime(1, rampStart)
  } else {
    const level = (rampStart - start) / (attackEnd - start)
    primeParam(param, 0, start)
    param.linearRampToValueAtTime(level, rampStart)
  }
  param.linearRampToValueAtTime(0, Math.max(end, rampStart))
}

/** Define um valor na hora. SOMENTE para nós que ainda não estão soando (antes do play/start). */
export function primeParam(param: RampableParam, value: number, now: number): void {
  param.cancelScheduledValues(now)
  param.setValueAtTime(value, now)
}
