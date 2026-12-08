import type { Cue, CueStep, GroupStep, StepKind, VolumeStep, WaitStep } from './types'

// Passos programados (Volume, Esperar, Tocar juntas): linhas do roteiro que não são música.
// Só funções puras: ler, normalizar, agrupar e descrever. Quem toca os passos é outra camada.

export const STEP_NAMES: Readonly<Record<StepKind, string>> = {
  volume: 'Volume',
  wait: 'Esperar',
  group: 'Tocar juntas',
}

const STEP_KINDS: readonly StepKind[] = ['volume', 'wait', 'group']

const DEFAULT_VOLUME: VolumeStep = { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }
const DEFAULT_WAIT: WaitStep = { kind: 'wait', seconds: 5, from: 'end' }
const DEFAULT_GROUP: GroupStep = { kind: 'group', count: 2 }

const TARGET_MAX = 100

export const isStep = (cue: Cue): cue is Cue & { step: CueStep } => cue.step !== undefined

/** Linha nova de passo, com os padrões (para `addCue`). */
export function createStepCue(kind: StepKind): Partial<Cue> {
  const defaults: CueStep = kind === 'volume' ? DEFAULT_VOLUME : kind === 'wait' ? DEFAULT_WAIT : DEFAULT_GROUP
  return { name: STEP_NAMES[kind], step: { ...defaults } }
}

/** Número limitado a [min, max] e arredondado ao `unit`; o que não é número finito vira `fallback`. */
function snap(value: unknown, min: number, max: number, unit: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.round(value / unit) * unit
  // Divide pelo inverso para não carregar erro de ponto flutuante (0,35000000000000003).
  const exact = unit < 1 ? Math.round(rounded / unit) / Math.round(1 / unit) : rounded
  return Math.min(max, Math.max(min, exact))
}

export function normalizeStep(step: CueStep): CueStep {
  switch (step.kind) {
    case 'volume':
      return {
        kind: 'volume',
        target: typeof step.target === 'string' && step.target !== '' ? step.target.slice(0, TARGET_MAX) : null,
        level: snap(step.level, 0, 1, 0.05, DEFAULT_VOLUME.level),
        seconds: snap(step.seconds, 0, 30, 0.5, DEFAULT_VOLUME.seconds),
        stopAtZero: step.stopAtZero !== false,
      }
    case 'wait':
      return {
        kind: 'wait',
        seconds: snap(step.seconds, 0.5, 600, 0.5, DEFAULT_WAIT.seconds),
        from: step.from === 'start' ? 'start' : 'end',
      }
    case 'group':
      return { kind: 'group', count: snap(step.count, 2, 10, 1, DEFAULT_GROUP.count) }
  }
}

/** Lê um passo do arquivo salvo; `undefined` se não for passo. Número inválido vira o padrão. */
export function sanitizeStep(raw: unknown): CueStep | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  if (!STEP_KINDS.includes(o.kind as StepKind)) return undefined
  // Os campos que faltam ou vêm errados caem nos padrões dentro de `normalizeStep`.
  return normalizeStep({ ...(o as object), kind: o.kind } as CueStep)
}

const isBreak = (cue: Cue): boolean => cue.step?.kind === 'wait' || cue.step?.kind === 'group'

/**
 * Índices das linhas do grupo: as `count` logo abaixo do cabeçalho em `index`. Uma Esperar ou outro
 * Tocar juntas encerra o grupo antes; um Volume entra. Vazio se a linha não é Tocar juntas.
 */
export function groupMembers(cues: readonly Cue[], index: number): number[] {
  const head = cues[index]?.step
  if (head?.kind !== 'group') return []
  const members: number[] = []
  for (let i = index + 1; i < cues.length && members.length < head.count; i++) {
    if (isBreak(cues[i])) break
    members.push(i)
  }
  return members
}

/** Id da linha de dentro do grupo → id do cabeçalho. */
export function groupOwners(cues: readonly Cue[]): ReadonlyMap<string, string> {
  const owners = new Map<string, string>()
  cues.forEach((cue, index) => {
    for (const member of groupMembers(cues, index)) owners.set(cues[member].id, cue.id)
  })
  return owners
}

/** Número da linha no roteiro, com dois dígitos: índice 4 → '05'. */
export const lineNumber = (index: number): string => String(index + 1).padStart(2, '0')

/** Segundos no jeito brasileiro: 2.5 → '2,5'. */
const secondsText = (value: number): string => String(value).replace('.', ',')

/** Texto da linha de passo no roteiro. */
export function stepLineText(cue: Cue & { step: CueStep }, cues: readonly Cue[]): string {
  const step = cue.step
  if (step.kind === 'wait') {
    return `Esperar ${secondsText(step.seconds)} s depois que a de cima ${step.from === 'start' ? 'começar' : 'acabar'}`
  }
  if (step.kind === 'group') {
    const count = groupMembers(cues, cues.findIndex((c) => c.id === cue.id)).length
    if (count === 0) return 'Tocar juntas: nenhuma linha abaixo'
    return count === 1 ? 'Tocar juntas: só 1 de baixo' : `Tocar juntas: as ${count} de baixo`
  }
  const targetIndex = step.target === null ? -1 : cues.findIndex((c) => c.id === step.target)
  const who =
    step.target === null
      ? 'todas as músicas'
      : targetIndex < 0
        ? 'música apagada'
        : `${lineNumber(targetIndex)} ${cues[targetIndex].name}`
  const level = `${Math.round(step.level * 100)}%`
  const stop = step.level === 0 ? (step.stopAtZero ? ' e parar' : ', sem parar') : ''
  const when = step.seconds === 0 ? 'na hora' : `em ${secondsText(step.seconds)} s`
  return `Volume: ${who} → ${level} ${when}${stop}`
}

/** Aviso do Tocar juntas com menos linhas de baixo que o pedido. */
export const groupShortfallText = (lines: number): string =>
  `Só ${lines}: uma Esperar, outro Tocar juntas ou o fim do roteiro encerra o grupo.`

/** Alvos do Volume: todas as músicas tocando (`id: null`) e cada música do roteiro ("05 Hino Nacional"). */
export function volumeTargetOptions(cues: readonly Cue[]): Array<{ id: string | null; label: string }> {
  const options: Array<{ id: string | null; label: string }> = [{ id: null, label: 'Todas as músicas tocando' }]
  cues.forEach((cue, index) => {
    if (!isStep(cue)) options.push({ id: cue.id, label: `${lineNumber(index)} ${cue.name}` })
  })
  return options
}
