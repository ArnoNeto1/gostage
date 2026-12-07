import { brDate } from '../backup/xlsxWriter'
import type { Project } from '../domain/types'
import type { SongTags } from '../services/songTags'
import type { EcadLine } from './ecadReport'

// As partes do relatório do ECAD que não dependem da tela: o nome do arquivo, devolver uma edição
// para a faixa ou o efeito e preencher o que falta pelas etiquetas dos áudios.

export type SongKind = 'cue' | 'pad'
export type SongField = 'songTitle' | 'songAuthors'

export interface SongRef {
  kind: SongKind
  id: string
}

export interface SongUpdate extends SongRef {
  patch: Partial<Record<SongField, string>>
}

/** Os caracteres que o Windows não aceita em nome de arquivo (os de controle saem à parte). */
const FORBIDDEN = /[\\/:*?"<>|]/g

/** `ECAD - <evento> - <dd-mm-aaaa>[ - parte N de M].xlsx`. */
export function ecadFileName(event: string, day: string, part: number, parts: number): string {
  const name = Array.from(event)
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join('')
    .replace(FORBIDDEN, '')
    .replace(/\s+/g, ' ').trim().slice(0, 80).trim().replace(/\.+$/, '') || 'Evento'
  const date = brDate(day).replaceAll('/', '-')
  const suffix = parts > 1 ? ` - parte ${part} de ${parts}` : ''
  return `ECAD - ${name} - ${date}${suffix}.xlsx`
}

const listOf = (project: Project, kind: SongKind) => (kind === 'cue' ? project.cues : project.pads)

/**
 * A mudança de título/autores de uma linha, para a faixa ou o efeito dela; `null` se ele não existe mais ou
 * se ganhou outro áudio depois de tocar (a edição fica só na linha do relatório).
 */
export function songEditFor(project: Project, line: Pick<EcadLine, 'kind' | 'refId' | 'linked'>, field: SongField, value: string): SongUpdate | null {
  if (line.linked === false || !listOf(project, line.kind).some((x) => x.id === line.refId)) return null
  return { kind: line.kind, id: line.refId, patch: { [field]: value } }
}

/** As faixas e os efeitos das linhas, uma vez cada. */
export function songRefs(lines: readonly Pick<EcadLine, 'kind' | 'refId'>[]): SongRef[] {
  const seen = new Set<string>()
  const out: SongRef[] = []
  for (const l of lines) {
    const key = `${l.kind}:${l.refId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind: l.kind, id: l.refId })
  }
  return out
}

/** O áudio de cada faixa/efeito (para ler as etiquetas); sem áudio ou sem a faixa = `null`. */
export function assetIdOf(project: Project, ref: SongRef): string | null {
  return listOf(project, ref.kind).find((x) => x.id === ref.id)?.assetId ?? null
}

/** Preenche só os campos VAZIOS, com as etiquetas do áudio (`tags` por id do áudio). Nada a mudar = fora da lista. */
export function fillEmptySongs(project: Project, refs: readonly SongRef[], tags: ReadonlyMap<string, SongTags | null>): SongUpdate[] {
  const out: SongUpdate[] = []
  for (const ref of refs) {
    const item = listOf(project, ref.kind).find((x) => x.id === ref.id)
    const assetId = item?.assetId
    const found = assetId ? tags.get(assetId) : null
    if (!item || !found) continue
    const patch: SongUpdate['patch'] = {}
    if (!item.songTitle.trim() && found.title) patch.songTitle = found.title
    if (!item.songAuthors.trim() && found.authors) patch.songAuthors = found.authors
    if (Object.keys(patch).length > 0) out.push({ ...ref, patch })
  }
  return out
}
