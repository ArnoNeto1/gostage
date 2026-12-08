/** Textos puros da tela "Abaixar a música quando houver voz". */

/** Legenda do botão MICROFONE quando a música está abaixada só pela voz. */
export const AUTO_DUCK_CAPTION = 'Automático (voz)'

/** Sensibilidade: "−40 dB" (sinal de menos tipográfico). */
export function dbText(db: number): string {
  return db < 0 ? `\u2212${Math.abs(db)} dB` : `${db} dB`
}

/** Tempo para subir: "1,5 s" (decimal só quando precisa). */
export function holdText(seconds: number): string {
  return `${seconds.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`
}
