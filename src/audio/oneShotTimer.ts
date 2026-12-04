/**
 * Temporizador de uma vez só: marcar de novo substitui o que estava marcado, e `clear` cancela
 * (sem efeito se não há nada marcado). Os prazos de um disparo do roteiro (fim de fade, pausa do <audio>).
 */
export class OneShotTimer {
  private timer: ReturnType<typeof setTimeout> | null = null

  /** Roda `action` daqui a `ms`, no lugar do que estava marcado. */
  set(ms: number, action: () => void): void {
    this.clear()
    this.timer = setTimeout(() => {
      this.timer = null
      action()
    }, ms)
  }

  clear(): void {
    if (this.timer === null) return
    clearTimeout(this.timer)
    this.timer = null
  }
}
