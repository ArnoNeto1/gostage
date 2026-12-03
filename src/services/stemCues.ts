import type { Cue } from '../domain/types'
import { normalizeCue } from '../domain/validation'
import { newId } from '../lib/ids'
import { quoted } from '../store/editLabels'
import { contentOf, recordEdit } from '../store/history'
import { useProjectStore } from '../store/projectStore'

/** Nome-base das faixas novas (faixa sem nome vira "Faixa"). */
const baseName = (cue: Cue): string => cue.name.trim() || 'Faixa'

/**
 * As duas faixas da separação: "<nome> (instrumental)" e "<nome> (voz)", cópias da original (corte,
 * fades, transição, etiqueta, nota, volume…) com ids novos e o áudio de cada uma.
 */
export function buildStemCues(source: Cue, instrumentalAssetId: string, vocalAssetId: string): [Cue, Cue] {
  const make = (assetId: string, label: string): Cue =>
    normalizeCue({ ...source, id: newId(), assetId, name: `${baseName(source)} (${label})` })
  return [make(instrumentalAssetId, 'instrumental'), make(vocalAssetId, 'voz')]
}

/** Nome do passo de Desfazer/Refazer. */
export const separationEditLabel = (source: Cue): string => `Separar voz de ${quoted(source.name)}`

/**
 * Põe as faixas logo depois da original (ou no fim, se ela saiu do roteiro), num passo só de
 * Desfazer — como as edições do store (revisão, autosave e histórico). A original não muda.
 * Retorna `false` se não há evento aberto.
 */
export function insertStemCues(sourceId: string, cues: readonly Cue[], label: string): boolean {
  let inserted = false
  useProjectStore.setState((state) => {
    const project = state.project
    if (!project || cues.length === 0) return state
    const index = project.cues.findIndex((cue) => cue.id === sourceId)
    const list = project.cues.slice()
    list.splice(index < 0 ? list.length : index + 1, 0, ...cues)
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
