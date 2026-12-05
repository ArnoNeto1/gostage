import { MIN_REGION } from '../../domain/validation'
import { formatDuration } from '../../lib/time'

// Geometria da forma de onda no editor (funções puras, testadas em tests/trimGeometry.test.ts):
// tempo ↔ posição, limites das alças Começo e Fim, teclado e régua. As alças trabalham em décimos de
// segundo, a mesma precisão dos campos de tempo.

/** Fim a menos disto do fim do arquivo grava "até o fim" (`null`). */
export const END_SNAP = 0.05
/** Setas nas alças: 0,1 s; com Shift, 1 s. */
export const KEY_STEP = 0.1
export const KEY_STEP_LARGE = 1

/** Folga de ponto flutuante nas contas com décimos (2,9 × 10 = 28,999…). */
const EPS = 1e-6

export const toTenth = (seconds: number): number => Math.round(seconds * 10) / 10
const floorTenth = (seconds: number): number => Math.floor(seconds * 10 + EPS) / 10
const ceilTenth = (seconds: number): number => Math.ceil(seconds * 10 - EPS) / 10

/** Tempo (s) → posição (px) na largura da forma de onda, dentro dela. */
export function timeToX(seconds: number, duration: number, width: number): number {
  if (!(duration > 0) || !(width > 0) || !Number.isFinite(seconds)) return 0
  return Math.min(width, Math.max(0, (seconds / duration) * width))
}

/** Posição (px) → tempo (s), dentro do arquivo. */
export function xToTime(x: number, duration: number, width: number): number {
  if (!(duration > 0) || !(width > 0) || !Number.isFinite(x)) return 0
  return Math.min(duration, Math.max(0, (x / width) * duration))
}

/** Maior Começo possível: o trecho mínimo (0,1 s) antes do Fim, ou do fim do arquivo. */
export function maxStart(duration: number, trimOut: number | null): number {
  const end = trimOut !== null && trimOut < duration ? trimOut : duration
  return Math.max(0, floorTenth(end - MIN_REGION))
}

/** Menor Fim possível: o trecho mínimo depois do Começo. */
export const minEnd = (trimIn: number): number => ceilTenth(Math.max(0, trimIn) + MIN_REGION)

/** Começo pedido (arrasto) → valor válido: no décimo de segundo, de 0 até o maior Começo. */
export function clampStart(seconds: number, duration: number, trimOut: number | null): number {
  return Math.min(maxStart(duration, trimOut), Math.max(0, toTenth(seconds)))
}

/** Fim pedido (arrasto) → valor válido; a até 0,05 s do fim do arquivo vira `null` ("até o fim"). */
export function clampEnd(seconds: number, duration: number, trimIn: number): number | null {
  const value = Math.max(minEnd(trimIn), toTenth(seconds))
  return value >= duration - END_SNAP ? null : value
}

/** Quanto uma tecla move a alça: segundos, ou até o mínimo/máximo dela; `null` = tecla que a alça não usa. */
export type KeyMove = number | 'min' | 'max'

export function keyMove(key: string, shift: boolean): KeyMove | null {
  const step = shift ? KEY_STEP_LARGE : KEY_STEP
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return step
    case 'ArrowLeft':
    case 'ArrowDown':
      return -step
    case 'Home':
      return 'min'
    case 'End':
      return 'max'
    default:
      return null
  }
}

/** Meia largura da área de pegar de cada alça (px). */
const GRIP = 8

/** Área de pegar de uma alça (px): onde começa, a largura e onde fica a linha dela. */
export interface GripArea {
  left: number
  width: number
  line: number
}

/**
 * Áreas de pegar de duas alças, a da esquerda em `xs` e a da direita em `xe` (o Começo e o Fim do corte, ou o
 * Início e o Fim do trecho). Coladas, cada uma fica com o seu lado: a da esquerda à esquerda, a outra à direita.
 */
export function gripAreas(xs: number, xe: number): { left: GripArea; right: GripArea } {
  const split = xe - xs < 2 * GRIP ? (xs + xe) / 2 : null
  const leftEnd = split ?? xs + GRIP
  const rightStart = split ?? xe - GRIP
  return {
    left: { left: xs - GRIP, width: leftEnd - xs + GRIP, line: xs },
    right: { left: rightStart, width: xe + GRIP - rightStart, line: xe },
  }
}

/** Começo depois de uma tecla (`start` = onde a alça está agora). */
export function nudgeStart(move: KeyMove, start: number, duration: number, trimOut: number | null): number {
  if (move === 'min') return 0
  if (move === 'max') return maxStart(duration, trimOut)
  return clampStart(start + move, duration, trimOut)
}

/** Fim depois de uma tecla (`end` = onde a alça está agora; o fim do arquivo se for "até o fim"). */
export function nudgeEnd(move: KeyMove, end: number, duration: number, trimIn: number): number | null {
  if (move === 'max') return null
  return clampEnd(move === 'min' ? minEnd(trimIn) : end + move, duration, trimIn)
}

/** "1:23,5": minutos, segundos e décimos, com vírgula como no resto da interface. */
export const clockText = (seconds: number): string => formatDuration(seconds, { tenths: true }).replace('.', ',')

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many)

/** O mesmo tempo por extenso, para o leitor de tela: "1 minuto e 23,5 segundos". */
export function spokenTime(seconds: number): string {
  const tenths = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 10))
  const minutes = Math.floor(tenths / 600)
  const rest = (tenths - minutes * 600) / 10
  const secondsText = `${rest.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${plural(rest, 'segundo', 'segundos')}`
  if (minutes === 0) return secondsText
  const minutesText = `${minutes} ${plural(minutes, 'minuto', 'minutos')}`
  return rest === 0 ? minutesText : `${minutesText} e ${secondsText}`
}

const RULER_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800]

/** Intervalo entre as marcas da régua (s): o menor que deixa pelo menos `minGap` px entre elas. */
export function rulerStep(duration: number, width: number, minGap = 64): number {
  if (!(duration > 0) || !(width > 0)) return RULER_STEPS[RULER_STEPS.length - 1]
  return RULER_STEPS.find((step) => (step / duration) * width >= minGap) ?? RULER_STEPS[RULER_STEPS.length - 1]
}
