import { newId } from '../lib/ids'
import { isStep } from './steps'
import type { Cue, CueList, Project, ProjectSettings } from './types'

// Listas do evento (abas do roteiro). As faixas ficam todas em `Project.cues`, em ordem; cada uma diz
// a sua lista em `listId`, e a ordem de uma lista é a ordem das faixas dela no array.

/** Id da lista de evento novo e da lista que um evento de versão anterior ganha ao abrir. */
export const DEFAULT_LIST_ID = 'principal'
/** Nome da lista de evento novo e de evento de versão anterior. */
export const DEFAULT_LIST_NAME = 'Roteiro'
/** Até 20 listas por evento. */
export const MAX_LISTS = 20
/** Tamanho máximo do nome de uma lista. */
export const LIST_NAME_MAX = 40

/** Segundos da emenda: os mesmos limites de `LIMITS.autoFollow` (validation.ts). */
const FOLLOW_SECONDS = { min: 1, max: 12, fallback: 6 } as const

type SequenceFields = Pick<ProjectSettings, 'sequenceFollow' | 'sequenceFollowSeconds' | 'sequenceSmartFollow'>

/** Os campos da sequência, nomeados igual em `CueList` e em `ProjectSettings`. */
export const SEQUENCE_FIELDS: ReadonlyArray<keyof SequenceFields> = [
  'sequenceFollow',
  'sequenceFollowSeconds',
  'sequenceSmartFollow',
]

/**
 * O menor "Lista N" livre. Começa em 2: a primeira lista do evento é a "Lista 1" (o "Roteiro").
 * Sem lista nenhuma, "Lista 1".
 */
export function nextListName(lists: readonly Pick<CueList, 'name'>[]): string {
  const used = new Set(lists.map((l) => l.name.trim()))
  for (let n = lists.length === 0 ? 1 : 2; ; n++) {
    if (!used.has(`Lista ${n}`)) return `Lista ${n}`
  }
}

/**
 * Lista nos limites: nome de 1 a 40 caracteres (vazio vira o "Lista N" livre entre `others`), segundos de
 * 1 a 12, chaves só com booleano (a troca inteligente só desliga com `false`, como nos ajustes).
 */
export function normalizeList(list: CueList, others: readonly Pick<CueList, 'name'>[] = []): CueList {
  const name = list.name.trim().slice(0, LIST_NAME_MAX).trim()
  const seconds = list.sequenceFollowSeconds
  return {
    id: list.id,
    name: name || nextListName(others),
    sequenceFollow: list.sequenceFollow === true,
    sequenceFollowSeconds: Number.isFinite(seconds)
      ? Math.min(FOLLOW_SECONDS.max, Math.max(FOLLOW_SECONDS.min, seconds))
      : FOLLOW_SECONDS.min,
    sequenceSmartFollow: list.sequenceSmartFollow !== false,
    loop: list.loop === true,
  }
}

/** Lista nova (id novo), com a sequência desligada como num evento novo, ou a de `from`. */
export function createList(name: string, from: Partial<CueList> = {}, others: readonly Pick<CueList, 'name'>[] = []): CueList {
  return normalizeList(
    {
      id: newId(),
      sequenceFollow: false,
      sequenceFollowSeconds: FOLLOW_SECONDS.fallback,
      sequenceSmartFollow: true,
      loop: false,
      ...from,
      name,
    },
    others,
  )
}

/** As faixas de uma lista, na ordem do roteiro. */
export function cuesOf(project: Pick<Project, 'cues'>, listId: string): Cue[] {
  return project.cues.filter((c) => c.listId === listId)
}

/** Id da primeira lista (a que recebe o que não tem lista). */
export function firstListId(project: Pick<Project, 'lists'>): string {
  return project.lists[0]?.id ?? DEFAULT_LIST_ID
}

/** A lista da faixa; lista desconhecida = a primeira. */
export function listOf(project: Pick<Project, 'lists'>, cue: Pick<Cue, 'listId'>): CueList | undefined {
  return project.lists.find((l) => l.id === cue.listId) ?? project.lists[0]
}

/** "Recomeçar do início ao terminar" só vale com a sequência da lista ligada. */
export function loopsBack(list: Pick<CueList, 'sequenceFollow' | 'loop'> | undefined): boolean {
  return list !== undefined && list.sequenceFollow && list.loop
}

/**
 * Para onde vai a emenda da linha `index` de uma lista (`cues` = as linhas dela): a linha de baixo; na
 * última linha, com o recomeçar (`loop`), a primeira música com áudio (ou vídeo) da lista, pulando passos (lista de
 * uma faixa: ela mesma), com `wrap`. `null` = não há para onde emendar.
 */
export function followTarget(cues: readonly Cue[], index: number, loop: boolean): { index: number; wrap: boolean } | null {
  if (index < 0 || index >= cues.length) return null
  if (index + 1 < cues.length) return { index: index + 1, wrap: false }
  if (!loop) return null
  const first = cues.findIndex((c) => !isStep(c) && (Boolean(c.assetId) || c.video !== undefined))
  return first < 0 ? null : { index: first, wrap: true }
}

/**
 * A faixa em que `cue` emenda, dentro da lista dela (`all` = as faixas do evento): a de baixo na lista ou, no
 * recomeçar, a primeira música (`followTarget`). Sem `lists` (ajustes do evento), sem recomeçar. A fila de ritmo e
 * a checagem usam a mesma regra da emenda.
 */
export function followCueOf(all: readonly Cue[], cue: Cue, lists?: readonly CueList[]): Cue | undefined {
  const cues = all.filter((c) => c.listId === cue.listId)
  const target = followTarget(cues, cues.indexOf(cue), loopsBack(lists?.find((l) => l.id === cue.listId)))
  return target ? cues[target.index] : undefined
}

/** Os campos da sequência de uma lista, para espelhar nos ajustes do evento. */
export function sequenceOf(list: SequenceFields): SequenceFields {
  return {
    sequenceFollow: list.sequenceFollow,
    sequenceFollowSeconds: list.sequenceFollowSeconds,
    sequenceSmartFollow: list.sequenceSmartFollow,
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Listas vindas de fora (banco, cópia). Evento de versão anterior (sem `lists`, ou sem nenhuma lista
 * válida) = uma lista "Roteiro" com a sequência dos ajustes do evento. Corta em 20; id repetido fica uma
 * vez só (a primeira). Os ajustes do evento devem então espelhar a primeira (`sequenceOf`).
 */
export function sanitizeLists(raw: unknown, settings: SequenceFields): CueList[] {
  const lists: CueList[] = []
  const ids = new Set<string>()
  for (const [index, item] of (Array.isArray(raw) ? raw : []).entries()) {
    if (lists.length >= MAX_LISTS) break
    if (!isObj(item)) continue
    // Sem id: um id fixo pela posição, para abrir de novo dar o mesmo (e as faixas seguirem nela).
    const id = typeof item.id === 'string' && item.id ? item.id.slice(0, 100) : `lista-${index}`
    if (ids.has(id)) continue
    ids.add(id)
    lists.push(
      normalizeList(
        {
          id,
          name: typeof item.name === 'string' ? item.name : '',
          sequenceFollow: item.sequenceFollow === true,
          sequenceFollowSeconds: typeof item.sequenceFollowSeconds === 'number' ? item.sequenceFollowSeconds : FOLLOW_SECONDS.fallback,
          sequenceSmartFollow: item.sequenceSmartFollow !== false,
          loop: item.loop === true,
        },
        lists,
      ),
    )
  }
  if (lists.length > 0) return lists
  return [{ id: DEFAULT_LIST_ID, name: DEFAULT_LIST_NAME, ...sequenceOf(settings), loop: false }]
}

/** Faixa de lista desconhecida vai para a primeira. Se todas já estão certas, volta o mesmo array. */
export function assignCuesToLists(cues: Cue[], lists: readonly CueList[]): Cue[] {
  const known = new Set(lists.map((l) => l.id))
  const first = lists[0]?.id ?? DEFAULT_LIST_ID
  return cues.every((c) => known.has(c.listId)) ? cues : cues.map((c) => (known.has(c.listId) ? c : { ...c, listId: first }))
}
