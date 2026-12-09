import { groupMembers, isStep, lineNumber, STEP_NAMES } from '../domain/steps'
import { listOf } from '../domain/lists'
import type { Cue, Project } from '../domain/types'
import type { CheckItem } from './checklist'

// Checagem dos passos programados (Volume, Esperar, Tocar juntas), função pura testada em
// tests/checklist.test.ts. Cada passo com problema vira um item da checagem antes do evento.

export type StepIssue = (
  /** Volume apontando para uma música que não está mais no roteiro. */
  | { kind: 'missingTarget'; id: string; number: string }
  /** Tocar juntas sem nenhuma linha abaixo. */
  | { kind: 'emptyGroup'; id: string; number: string }
  /** Tocar juntas com uma linha só abaixo. */
  | { kind: 'shortGroup'; id: string; number: string }
  /** Esperar na última linha: depois da espera não há o que tocar. */
  | { kind: 'lastWait'; id: string; number: string }
  /** Esperar o fim de uma faixa que repete (só conta se o Repetir for desligado ao vivo). */
  | { kind: 'loopWait'; id: string; number: string; name: string }
) & {
  /** Nome da lista, só com mais de uma lista no evento: o texto cita de onde é o passo. */
  list?: string
}

const shortName = (name: string): string => {
  const chars = Array.from(name.trim() || 'sem nome')
  return chars.length > 40 ? `${chars.slice(0, 39).join('')}…` : chars.join('')
}

/**
 * Os passos do evento que merecem aviso, lista por lista (a posição de um passo conta dentro da lista dele).
 * Com mais de uma lista, cada aviso leva o nome da lista.
 */
export function findProjectStepIssues(project: Pick<Project, 'cues' | 'lists'>): StepIssue[] {
  if (project.lists.length <= 1) return findStepIssues(project.cues)
  // O alvo do Volume vale em qualquer lista (o passo acha a música onde ela estiver): só é "apagada" fora do evento.
  const musicIds = musicIdsOf(project.cues)
  return project.lists.flatMap((list) =>
    findStepIssues(
      project.cues.filter((cue) => listOf(project, cue)?.id === list.id),
      list.name.trim() || 'Sem nome',
      musicIds,
    ),
  )
}

const musicIdsOf = (cues: readonly Cue[]): Set<string> => new Set(cues.filter((cue) => !isStep(cue)).map((cue) => cue.id))

/**
 * Os passos do roteiro que merecem aviso, na ordem das linhas. `list`: nome da lista, para citar no texto.
 * `musicIds`: as músicas que um Volume pode atingir (padrão: as de `cues`).
 */
export function findStepIssues(cues: readonly Cue[], list?: string, musicIds: ReadonlySet<string> = musicIdsOf(cues)): StepIssue[] {
  const issues: StepIssue[] = []
  cues.forEach((cue, index) => {
    const step = cue.step
    // Foto e Sequência de fotos (telão): sem aviso por enquanto.
    if (!step || step.kind === 'photo' || step.kind === 'slideshow') return
    const at = { id: cue.id, number: lineNumber(index), ...(list === undefined ? {} : { list }) }
    if (step.kind === 'volume') {
      if (step.target !== null && !musicIds.has(step.target)) issues.push({ kind: 'missingTarget', ...at })
    } else if (step.kind === 'group') {
      const members = groupMembers(cues, index).length
      if (members === 0) issues.push({ kind: 'emptyGroup', ...at })
      else if (members === 1) issues.push({ kind: 'shortGroup', ...at })
    } else if (index === cues.length - 1) {
      issues.push({ kind: 'lastWait', ...at })
    } else {
      const above = cues[index - 1]
      if (step.from === 'end' && above && !isStep(above) && above.loop) {
        issues.push({ kind: 'loopWait', ...at, name: above.name })
      }
    }
  })
  return issues
}

function stepText(issue: StepIssue): string {
  const head = `${issue.list === undefined ? '' : `${issue.list}: `}${issue.list === undefined ? 'O' : 'o'} passo ${issue.number}`
  switch (issue.kind) {
    case 'missingTarget':
      return `${head} aponta para uma música que foi apagada do roteiro.`
    case 'emptyGroup':
      return `${head} não tem linhas abaixo para tocar juntas.`
    case 'shortGroup':
      return `${head} tem só 1 linha abaixo para tocar junto.`
    case 'lastWait':
      return `${head} é a última linha: não há o que tocar depois da espera.`
    case 'loopWait':
      return `${head} espera «${shortName(issue.name)}» acabar, mas ela repete: só conta se o Repetir for desligado ao vivo.`
  }
}

const stepTitle = (issue: StepIssue): string =>
  `Passo ${STEP_NAMES[issue.kind === 'missingTarget' ? 'volume' : issue.kind === 'emptyGroup' || issue.kind === 'shortGroup' ? 'group' : 'wait']}`

/** Um item da checagem por passo com problema; o de Repetir é só informativo. */
export function stepItems(issues: readonly StepIssue[]): CheckItem[] {
  return issues.map((issue) => ({
    id: `step-${issue.id}` as const,
    tone: issue.kind === 'loopWait' ? ('info' as const) : ('warn' as const),
    title: stepTitle(issue),
    text: stepText(issue),
    action: { label: 'Abrir o passo', run: { kind: 'openCue' as const, cueId: issue.id } },
  }))
}
