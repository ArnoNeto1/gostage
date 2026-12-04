import type { ChannelTiming } from '../../audio/types'

/** Ponto do ponteiro (px na tela) → fração da barra, de 0 a 1. Barra sem largura ou ponteiro inválido: 0. */
export function seekFraction(clientX: number, left: number, width: number): number {
  if (!(width > 0) || !Number.isFinite(clientX) || !Number.isFinite(left)) return 0
  return Math.min(1, Math.max(0, (clientX - left) / width))
}

/** Fração da barra → ponto do arquivo (s), dentro do trecho tocado. `null`: duração desconhecida ou zero. */
export function seekTarget(fraction: number, timing: Pick<ChannelTiming, 'regionStart' | 'length'>): number | null {
  if (!Number.isFinite(timing.length) || !(timing.length > 0)) return null
  const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0
  return timing.regionStart + clamped * timing.length
}

/** Só o botão principal começa a buscar; no ao vivo, só com Alt (um clique perdido não pula a música). */
export function canStartSeek(live: boolean, altKey: boolean, button: number): boolean {
  return button === 0 && (!live || altKey)
}
