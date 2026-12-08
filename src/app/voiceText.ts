/** Textos puros da tela "Abaixar a música quando houver voz". */

/** Legenda do botão MICROFONE quando a música está abaixada só pela voz. */
export const AUTO_DUCK_CAPTION = 'Automático (voz)'

/** Legenda do botão MICROFONE quando há voz mas o operador segurou a música em cima. */
export const HELD_DUCK_CAPTION = 'Voz segurada'

/** Legenda do MICROFONE conforme o automático; `null` = sem legenda. */
export function duckCaption(auto: boolean, held: boolean): string | null {
  return auto ? AUTO_DUCK_CAPTION : held ? HELD_DUCK_CAPTION : null
}

/** Dica do diálogo: o microfone do palco também escuta a música das caixas. */
export const VOICE_CALIBRATION_HINT = 'Ajuste com a música tocando: "voz" não pode acender só com o som das caixas.'

/** Aviso ao desligar o abaixar pela voz clicando no selo "voz" da entrada. */
export function voiceOffMessage(name: string): string {
  return `Abaixar pela voz desligado em ${name}`
}

/** Sensibilidade: "−40 dB" (sinal de menos tipográfico). */
export function dbText(db: number): string {
  return db < 0 ? `\u2212${Math.abs(db)} dB` : `${db} dB`
}

/** Tempo para subir: "1,5 s" (decimal só quando precisa). */
export function holdText(seconds: number): string {
  return `${seconds.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`
}
