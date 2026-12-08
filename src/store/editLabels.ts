import { padHotkey } from '../domain/defaults'
import type { Cue, CueList, Pad, ProjectSettings } from '../domain/types'
import type { EditInfo } from './history'

// Nomes dos passos de Desfazer/Refazer (dica dos botões e aviso depois de desfazer) e quais
// edições se juntam num passo só: as contínuas, de um campo só (arrastar um slider, digitar).

/** Tamanho máximo do nome dentro do rótulo. */
const NAME_IN_LABEL = 40

/**
 * Campos editados aos poucos (slider, digitação, setas nas alças da forma de onda). Os demais são
 * cliques: cada um é um passo. Um arrasto de alça grava uma vez só, ao soltar.
 */
const CONTINUOUS_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'note',
  'songTitle',
  'songAuthors',
  'volume',
  'trimIn',
  'trimOut',
  'vampStart',
  'vampEnd',
  'fadeIn',
  'fadeOut',
  'crossfadeDuration',
  'autoFollowSeconds',
  'duckLevel',
  'duckAttack',
  'duckRelease',
  'fadeAllDuration',
  'lowerLevel',
  'manualFadeOut',
  'loopCrossfade',
  'eq',
  'masterEq',
  'sequenceFollowSeconds',
  // O passo (Volume, Esperar, Tocar juntas) é editado por sliders e campos: arrastar vale um passo só.
  'step',
])

/** Campos com várias faixas (os equalizadores): cada faixa (Graves, Médios, Agudos) é um controle. */
const BAND_FIELDS: ReadonlySet<string> = new Set(['eq', 'masterEq'])

type Obj = Record<string, unknown>
const isPlainObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Mesmo valor: igual, ou objeto simples com os mesmos campos iguais (o equalizador). */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!isPlainObject(a) || !isPlainObject(b)) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) if (!Object.is(a[key], b[key])) return false
  return true
}

/** Nome entre aspas, curto; vazio vira "sem nome". */
export function quoted(name: string): string {
  const text = name.trim()
  if (!text) return 'sem nome'
  return `“${text.length > NAME_IN_LABEL ? `${text.slice(0, NAME_IN_LABEL - 1).trimEnd()}…` : text}”`
}

/** Banco + tecla do efeito: "A1", "BQ". */
export const padRef = (pad: Pick<Pad, 'bank' | 'slot'>): string => `${pad.bank}${padHotkey(pad.slot)}`

/**
 * Campos que mudaram. Comparação rasa (faixas, efeitos e ajustes só têm valores simples), menos o
 * equalizador, comparado faixa a faixa: um objeto novo com os mesmos ganhos não é mudança.
 */
export function changedFields<T extends object>(before: T, after: T): Array<keyof T> {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)] as Array<keyof T>)
  return [...keys].filter((key) => !sameValue(before[key], after[key]))
}

/** As faixas de um equalizador (`{}` se o campo não existe). */
function bandsOf(owner: object | undefined, field: string): Obj {
  const value = (owner as Obj | undefined)?.[field]
  return isPlainObject(value) ? value : {}
}

/**
 * Chave de agrupamento: só para a edição contínua de um campo só. No equalizador, cada faixa é um
 * controle: arrastar uma vira um passo; mexer em mais de uma de uma vez (Zerar) é um clique, um
 * passo próprio. `before`/`after` são o alvo antes e depois (para saber qual faixa mudou).
 */
function groupKey(target: string, changed: readonly PropertyKey[], before?: object, after?: object): string | undefined {
  if (changed.length !== 1) return undefined
  const field = String(changed[0])
  if (!CONTINUOUS_FIELDS.has(field)) return undefined
  if (!BAND_FIELDS.has(field)) return `${target}:${field}`
  const bands = changedFields(bandsOf(before, field), bandsOf(after, field))
  return bands.length === 1 ? `${target}:${field}.${bands[0]}` : undefined
}

const verbFor = (changed: readonly PropertyKey[]): string =>
  changed.length === 1 && changed[0] === 'name' ? 'Renomear' : 'Editar'

/** Como a linha do roteiro aparece nos rótulos: "passo" (Volume, Esperar, Tocar juntas) ou "faixa". */
export const itemNoun = (cue: Pick<Cue, 'step'>): 'passo' | 'faixa' => (cue.step ? 'passo' : 'faixa')

/** Edição de uma faixa (pelo nome de antes): "Editar faixa “Entrada”", "Renomear faixa “Hino”". */
export function cueEdit(cue: Cue, changed: ReadonlyArray<keyof Cue>, next?: Cue): EditInfo {
  return { label: `${verbFor(changed)} ${itemNoun(cue)} ${quoted(cue.name)}`, key: groupKey(`faixa:${cue.id}`, changed, cue, next) }
}

/** Edição de um efeito existente: trocar o áudio, renomear ou editar. */
export function padEdit(pad: Pad, changed: ReadonlyArray<keyof Pad>): EditInfo {
  if (changed.includes('assetId')) return { label: `Trocar o áudio do efeito ${padRef(pad)}` }
  return { label: `${verbFor(changed)} efeito ${padRef(pad)}`, key: groupKey(`efeito:${pad.id}`, changed) }
}

/** Nome do passo quando só o roteiro em sequência mudou; os demais ajustes são "Ajustes do evento". */
const onOff = (on: boolean): string => (on ? 'Ligar' : 'Desligar')
const SEQUENCE_LABELS: Readonly<Partial<Record<keyof ProjectSettings, (after: ProjectSettings | undefined) => string>>> = {
  sequenceFollow: (after) => `${onOff(after?.sequenceFollow ?? true)} o roteiro em sequência`,
  sequenceFollowSeconds: () => 'Segundos da emenda do roteiro',
  sequenceSmartFollow: (after) => `${onOff(after?.sequenceSmartFollow ?? true)} a troca inteligente do roteiro`,
}

/** Nome do passo quando só um campo da lista mudou; os demais são "Editar a lista". */
const LIST_LABELS: Readonly<Partial<Record<keyof CueList, (name: string, after: CueList) => string>>> = {
  name: (name) => `Renomear a lista ${name}`,
  sequenceFollow: (name, after) => `${onOff(after.sequenceFollow)} a sequência da lista ${name}`,
  sequenceFollowSeconds: (name) => `Segundos da emenda da lista ${name}`,
  sequenceSmartFollow: (name, after) => `${onOff(after.sequenceSmartFollow)} a troca inteligente da lista ${name}`,
  loop: (name, after) => `${onOff(after.loop)} o recomeçar da lista ${name}`,
}

/** Edição de uma lista (pelo nome de antes): renomear, a sequência dela, o recomeçar. */
export function listEdit(list: CueList, changed: ReadonlyArray<keyof CueList>, next: CueList): EditInfo {
  const name = quoted(list.name)
  const label = (changed.length === 1 && LIST_LABELS[changed[0]]?.(name, next)) || `Editar a lista ${name}`
  return { label, key: groupKey(`lista:${list.id}`, changed) }
}

/** Passos das listas: criar, mover, excluir, e levar uma linha para outra lista. */
export const LIST_LABEL = {
  add: (list: CueList): EditInfo => ({ label: `Nova lista ${quoted(list.name)}` }),
  move: (list: CueList): EditInfo => ({ label: `Mover a lista ${quoted(list.name)}` }),
  remove: (list: CueList): EditInfo => ({ label: `Excluir a lista ${quoted(list.name)}` }),
  moveCue: (cue: Cue, list: CueList): EditInfo => ({ label: `Mover ${quoted(cue.name)} para a lista ${quoted(list.name)}` }),
  applyFollow: (list: CueList): EditInfo => ({ label: `Emendar todas as faixas da lista ${quoted(list.name)}` }),
}

/** Aplicar a emenda do roteiro a todas as faixas (um passo só). */
export const APPLY_FOLLOW_EDIT: EditInfo = { label: 'Emendar todas as faixas' }

/** Ajustes do evento. O volume Geral é operação ao vivo, não edição: sozinho, não vira passo (`null`). */
export function settingsEdit(
  changed: ReadonlyArray<keyof ProjectSettings>,
  before?: ProjectSettings,
  after?: ProjectSettings,
): EditInfo | null {
  const edited = changed.filter((field) => field !== 'masterVolume')
  if (edited.length === 0) return null
  const label = (edited.length === 1 && SEQUENCE_LABELS[edited[0]]?.(after)) || 'Ajustes do evento'
  return { label, key: groupKey('ajustes', edited, before, after) }
}
