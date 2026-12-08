import { firstListId } from '../domain/lists'
import { effectiveFollow, sequenceFor, type SequenceSource } from '../domain/sequence'
import type { Cue } from '../domain/types'
import { normalizeCue } from '../domain/validation'
import { newId } from '../lib/ids'
import { quoted } from '../store/editLabels'
import { contentOf, recordEdit } from '../store/history'
import { useProjectStore } from '../store/projectStore'
import type { ToastLevel } from '../store/uiStore'

/** Nome-base das faixas novas (faixa sem nome vira "Faixa"). */
const baseName = (cue: Cue): string => cue.name.trim() || 'Faixa'

/**
 * As duas faixas da separação: "<nome> (instrumental)" e "<nome> (voz)", cópias da original (corte,
 * fades, transição, etiqueta, nota, volume…) com ids novos e o áudio de cada uma. Nascem sem
 * "Emendar na próxima": no roteiro [original, instrumental, voz], o instrumental emendaria na voz
 * a cappella no meio do ao vivo.
 */
export function buildStemCues(source: Cue, instrumentalAssetId: string, vocalAssetId: string): [Cue, Cue] {
  const make = (assetId: string, label: string): Cue =>
    normalizeCue({ ...source, id: newId(), assetId, name: `${baseName(source)} (${label})`, autoFollow: false })
  return [make(instrumentalAssetId, 'instrumental'), make(vocalAssetId, 'voz')]
}

/** A faixa emenda na próxima de verdade? (Repetindo, a emenda não vale: ela só sai quando o operador abaixar.) */
export const emendsNext = (cue: Cue, sequence: SequenceSource): boolean => effectiveFollow(cue, sequence).autoFollow && !cue.loop

/**
 * Aviso de separação pronta. A original não é mudada; se ela emenda na próxima, a próxima agora é o
 * instrumental: o aviso diz isso com todas as letras, pede para conferir a ordem e fica na tela até
 * o operador dispensar. `original` = a faixa como está no roteiro agora (`undefined` se saiu dele).
 */
export function separationReadyNotice(
  original: Cue | undefined,
  [instrumental, vocal]: readonly [Cue, Cue],
  sequence: SequenceSource,
): { level: ToastLevel; message: string; sticky: boolean } {
  const chain = sequenceFor(original ?? instrumental, sequence).sequenceFollow
    ? ` Com o roteiro em sequência, “${instrumental.name}” também vai emendar em “${vocal.name}”.`
    : ''
  const ready = `Separação pronta: “${instrumental.name}” e “${vocal.name}” entraram no roteiro, logo depois da original.${chain}`
  if (!original || !emendsNext(original, sequence)) return { level: 'info', message: ready, sticky: false }
  return {
    level: 'warning',
    message: `${ready} Atenção: “${original.name}” emenda na próxima e agora vai emendar em “${instrumental.name}”. Confira a ordem do roteiro.`,
    sticky: true,
  }
}

/** Nome do passo de Desfazer/Refazer. */
export const separationEditLabel = (source: Cue): string => `Separar voz de ${quoted(source.name)}`

/**
 * Põe as faixas logo depois da original (ou no fim, se ela saiu do roteiro), na lista dela agora (ou na primeira), num passo só de
 * Desfazer — como as edições do store (revisão, autosave e histórico). A original não muda.
 * Retorna `false` se não há evento aberto.
 */
export function insertStemCues(sourceId: string, cues: readonly Cue[], label: string): boolean {
  let inserted = false
  useProjectStore.setState((state) => {
    const project = state.project
    if (!project || cues.length === 0) return state
    const index = project.cues.findIndex((cue) => cue.id === sourceId)
    // A lista de agora da original (ela pode ter mudado de lista durante a separação); sem ela, a primeira.
    const known = project.cues[index]?.listId
    const listId = known && project.lists.some((l) => l.id === known) ? known : firstListId(project)
    const list = project.cues.slice()
    list.splice(index < 0 ? list.length : index + 1, 0, ...cues.map((cue) => ({ ...cue, listId })))
    const now = Date.now()
    inserted = true
    return {
      project: { ...project, cues: list, updatedAt: now },
      revision: state.revision + 1,
      saveStatus: 'pending',
      history: recordEdit(state.history, contentOf(project), { label }, now),
    }
  })
  return inserted
}
