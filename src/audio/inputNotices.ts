/** Quem recebe os avisos da mesa (os hooks do InputMixer). */
interface NoticeTarget {
  notice(level: 'info' | 'warning' | 'error', message: string): void
}

/**
 * Avisos de um mesmo acontecimento da mesa (um passo de reconciliação, um `devicechange`, o `ended`
 * de um aparelho): um aviso por tipo, com os nomes dos canais juntos ("ENTRADA DESCONECTADA:
 * Guitarra, Violão"). O motor guarda um aviso por turno: um aviso por canal apagaria os outros.
 */
export class InputNotices {
  private readonly gone: string[] = []
  private readonly back: string[] = []
  /** Motivo → canais que não abriram por ele. */
  private readonly failed = new Map<string, string[]>()

  disconnected(name: string): void {
    this.gone.push(name)
  }

  reconnected(name: string): void {
    this.back.push(name)
  }

  openFailed(name: string, reason: string): void {
    this.failed.set(reason, [...(this.failed.get(reason) ?? []), name])
  }

  /** Dá os avisos juntados até aqui e esvazia (o mesmo lote serve às fases seguintes do acontecimento). */
  flush(target: NoticeTarget): void {
    if (this.gone.length > 0) target.notice('error', `ENTRADA DESCONECTADA: ${this.gone.join(', ')}`)
    if (this.back.length > 0) target.notice('warning', `Entrada reconectada: ${this.back.join(', ')}`)
    if (this.failed.size > 0) {
      const parts = [...this.failed].map(([reason, names]) => `${names.map((n) => `"${n}"`).join(', ')}: ${reason}`)
      target.notice('error', parts.join('; '))
    }
    this.gone.length = 0
    this.back.length = 0
    this.failed.clear()
  }
}
