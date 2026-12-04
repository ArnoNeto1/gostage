import { LIMITS } from '../../domain/validation'

const STEP_PERCENT = 5
/** Folga contra a vírgula flutuante (0,7 × 100 = 70,00000000000001). */
const EPS = 1e-6
const [MIN, MAX] = LIMITS.cueVolume

/**
 * Botões − e + do volume da faixa: vai para o múltiplo de 5% seguinte no sentido pedido (de 102%, o −
 * dá 100% e o + dá 105%), sempre diferente do atual e dentro de `LIMITS.cueVolume`.
 */
export function stepVolume(current: number, direction: -1 | 1): number {
  const percent = (Number.isFinite(current) ? current : 0) * 100
  const next =
    direction > 0
      ? (Math.floor((percent + EPS) / STEP_PERCENT) + 1) * STEP_PERCENT
      : (Math.ceil((percent - EPS) / STEP_PERCENT) - 1) * STEP_PERCENT
  return Math.min(MAX, Math.max(MIN, next / 100))
}

/** O − só vale acima de 0%; o + só abaixo de 150%. */
export function canStep(current: number, direction: -1 | 1): boolean {
  return direction > 0 ? current < MAX - EPS : current > MIN + EPS
}
