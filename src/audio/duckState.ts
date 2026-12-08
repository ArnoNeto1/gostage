/**
 * Ducking manual (botão MICROFONE) e automático (voz nas entradas) juntos, sem Web Audio.
 * - Botão ligado na mão: abaixa, e a voz não muda nada.
 * - Música abaixada só pela voz: apertar o botão sobe e segura o automático até a voz parar.
 *   Apertar de novo enquanto segura devolve ao automático.
 * - Modo "segurar" (setManual true/false): soltar devolve ao automático.
 */
export class DuckState {
  private manual = false
  private voice = false
  /** O operador subiu a música durante a voz: o automático fica de fora até a voz parar. */
  private held = false

  /** Efetivo: a música está abaixada. */
  get active(): boolean {
    return this.manual || (this.voice && !this.held)
  }

  /** Abaixada só pela voz. */
  get auto(): boolean {
    return !this.manual && this.voice && !this.held
  }

  setManual(on: boolean): void {
    this.manual = on
    this.held = false
  }

  toggleManual(): void {
    if (this.manual) this.manual = false
    else if (this.voice) this.held = !this.held
    else this.manual = true
  }

  setAuto(on: boolean): void {
    this.voice = on
    if (!on) this.held = false
  }
}
