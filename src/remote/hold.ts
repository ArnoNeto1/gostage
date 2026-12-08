// Botão de segurar (o Pânico do celular): dispara só se ficar apertado pelo tempo todo.

export interface HoldTimers {
  set(fn: () => void, ms: number): unknown
  clear(id: unknown): void
  now(): number
}

const realTimers: HoldTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  now: () => performance.now(),
}

/** Marca "já disparou, ainda apertado" no lugar do temporizador. */
const FIRED = Symbol('fired')

export interface Hold {
  down(): void
  up(): void
  /** 0 a 1: quanto do tempo já passou (0 se não está apertado). `now` no mesmo relógio de `timers.now()`. */
  progress(now: number): number
}

export function createHold(ms: number, onFire: () => void, timers: HoldTimers = realTimers): Hold {
  let timer: unknown = null
  let startedAt = 0
  const stop = (): void => {
    if (timer !== null && timer !== FIRED) timers.clear(timer)
    timer = null
  }
  return {
    down() {
      if (timer !== null) return
      startedAt = timers.now()
      timer = timers.set(() => {
        // Depois de disparar, soltar e apertar de novo recomeça; manter apertado não repete.
        timer = FIRED
        onFire()
      }, ms)
    },
    up() {
      stop()
    },
    progress(now) {
      if (timer === null) return 0
      if (timer === FIRED) return 1
      return Math.min(1, Math.max(0, (now - startedAt) / ms))
    },
  }
}
