import { padHotkey } from '../domain/defaults'
import type { Cue, Pad, ProjectSettings } from '../domain/types'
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
  'volume',
  'trimIn',
  'trimOut',
  'fadeIn',
  'fadeOut',
  'crossfadeDuration',
  'autoFollowSeconds',
  'duckLevel',
  'duckAttack',
  'duckRelease',
  'fadeAllDuration',
  'manualFadeOut',
  'loopCrossfade',
])

/** Nome entre aspas, curto; vazio vira "sem nome". */
export function quoted(name: string): string {
  const text = name.trim()
  if (!text) return 'sem nome'
  return `“${text.length > NAME_IN_LABEL ? `${text.slice(0, NAME_IN_LABEL - 1).trimEnd()}…` : text}”`
}

/** Banco + tecla do efeito: "A1", "BQ". */
export const padRef = (pad: Pick<Pad, 'bank' | 'slot'>): string => `${pad.bank}${padHotkey(pad.slot)}`

/** Campos que mudaram (comparação rasa: faixas, efeitos e ajustes só têm valores simples). */
export function changedFields<T extends object>(before: T, after: T): Array<keyof T> {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)] as Array<keyof T>)
  return [...keys].filter((key) => !Object.is(before[key], after[key]))
}

/** Chave de agrupamento: só para a edição contínua de um campo só. */
function groupKey(target: string, changed: readonly PropertyKey[]): string | undefined {
  if (changed.length !== 1) return undefined
  const field = String(changed[0])
  return CONTINUOUS_FIELDS.has(field) ? `${target}:${field}` : undefined
}

const verbFor = (changed: readonly PropertyKey[]): string =>
  changed.length === 1 && changed[0] === 'name' ? 'Renomear' : 'Editar'

/** Edição de uma faixa (pelo nome de antes): "Editar faixa “Entrada”", "Renomear faixa “Hino”". */
export function cueEdit(cue: Cue, changed: ReadonlyArray<keyof Cue>): EditInfo {
  return { label: `${verbFor(changed)} faixa ${quoted(cue.name)}`, key: groupKey(`faixa:${cue.id}`, changed) }
}

/** Edição de um efeito existente: trocar o áudio, renomear ou editar. */
export function padEdit(pad: Pad, changed: ReadonlyArray<keyof Pad>): EditInfo {
  if (changed.includes('assetId')) return { label: `Trocar o áudio do efeito ${padRef(pad)}` }
  return { label: `${verbFor(changed)} efeito ${padRef(pad)}`, key: groupKey(`efeito:${pad.id}`, changed) }
}

/** Ajustes do evento. O volume Geral é operação ao vivo, não edição: sozinho, não vira passo (`null`). */
export function settingsEdit(changed: ReadonlyArray<keyof ProjectSettings>): EditInfo | null {
  const edited = changed.filter((field) => field !== 'masterVolume')
  return edited.length === 0 ? null : { label: 'Ajustes do evento', key: groupKey('ajustes', edited) }
}
