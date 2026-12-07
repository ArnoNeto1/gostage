import { SONG_TEXT_MAX } from '../domain/validation'

// Título e autores da música, lidos das etiquetas do arquivo (ID3, MP4...), para o relatório do ECAD.

export interface SongTags {
  title: string
  authors: string
}

const clean = (text: string): string => text.trim().slice(0, SONG_TEXT_MAX)

/**
 * Título (`title`) e autores (`composers`, unidos por " / ") do arquivo. `null` se não há nenhum dos
 * dois ou se a leitura falhou: nunca lança, a importação não pode depender disto. A biblioteca só
 * carrega quando é usada.
 */
export async function readSongTags(blob: Blob): Promise<SongTags | null> {
  try {
    const { parseBlob } = await import('music-metadata')
    const { common } = await parseBlob(blob, { skipCovers: true })
    const title = clean(common.title ?? '')
    const authors = clean((common.composers ?? []).map((name) => name.trim()).filter(Boolean).join(' / '))
    return title || authors ? { title, authors } : null
  } catch {
    return null
  }
}

/**
 * Campos de uma faixa ou efeito que já existe quando o áudio dele é trocado: o arquivo novo manda.
 * Sem etiquetas, os dois ficam vazios (a música antiga não pode seguir no relatório com outro áudio).
 */
export function songFieldsOnReplace(tags: SongTags | null): { songTitle: string; songAuthors: string } {
  return { songTitle: tags?.title ?? '', songAuthors: tags?.authors ?? '' }
}

/** Campos da faixa ou do efeito que a importação preenche com as etiquetas (nada, sem etiquetas). */
export function songFieldsFromTags(tags: SongTags | null): { songTitle?: string; songAuthors?: string } {
  return tags ? { songTitle: tags.title, songAuthors: tags.authors } : {}
}
