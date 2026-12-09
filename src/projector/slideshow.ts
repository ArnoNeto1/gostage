// A Sequência de fotos pelo relógio: a foto da vez sai do tempo desde o começo, então uma sequência
// coberta continua contando por baixo e volta na foto certa. Tempos em ms; `seconds` = cada foto.

const elapsed = (startedAt: number, now: number): number => Math.max(0, now - startedAt)

/** A foto à mostra (0…count-1), repetindo do começo; sem fotos = -1. */
export function slideIndex(startedAt: number, now: number, count: number, seconds: number): number {
  if (count <= 0) return -1
  return Math.floor(elapsed(startedAt, now) / (seconds * 1000)) % count
}

/** Quanto falta (ms) para a próxima foto. */
export function msToNextSlide(startedAt: number, now: number, seconds: number): number {
  const period = seconds * 1000
  return period - (elapsed(startedAt, now) % period)
}
