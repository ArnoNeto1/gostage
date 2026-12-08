/**
 * Ducking manual (botão MICROFONE) e automático (voz nas entradas) juntos, sem Web Audio.
 * - Botão ligado na mão: abaixa, e a voz não muda nada. Desligar o botão durante a voz sobe a música e
 *   segura o automático (vale o que o operador fez).
 * - Música abaixada só pela voz: apertar o botão sobe e segura o automático até a voz parar.
 *   Apertar de novo enquanto segura devolve ao automático.
 * - Modo "segurar" (setManual true/false): soltar devolve ao automático.
 */
export class DuckState {
  private manual = false
  private voice = false
  /** O operador subiu a música durante a voz: o automático fica de fora até a voz parar. */
  private holding = false

  /** Efetivo: a música está abaixada. */
  get active(): boolean {
    return this.manual || (this.voice && !this.holding)
  }

  /** Abaixada só pela voz. */
  get auto(): boolean {
    return !this.manual && this.voice && !this.holding
  }

  /** Há voz e o operador segurou o automático (a música fica em cima até a voz parar). */
  get held(): boolean {
    return !this.manual && this.voice && this.holding
  }

  setManual(on: boolean): void {
    this.manual = on
    this.holding = false
  }

  toggleManual(): void {
    if (this.manual) {
      this.manual = false
      this.holding = this.voice
    } else if (this.voice) this.holding = !this.holding
    else this.manual = true
  }

  setAuto(on: boolean): void {
    this.voice = on
    if (!on) this.holding = false
  }
}
