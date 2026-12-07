import { describe, expect, it } from 'vitest'
import { readSongTags, songFieldsFromTags, songFieldsOnReplace } from '../src/services/songTags'

const latin1 = (text: string): number[] => [...text].map((c) => c.charCodeAt(0) & 0xff)
const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const syncsafe = (n: number): number[] => [(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f]

/** Quadro de texto ID3v2.3 (codificação ISO-8859-1). */
function textFrame(id: string, text: string): number[] {
  const body = [0, ...latin1(text)]
  return [...latin1(id), ...u32(body.length), 0, 0, ...body]
}

/** MP3 sintético: etiqueta ID3v2.3 + alguns quadros MPEG1 Layer III (128 kbps, 44,1 kHz) em silêncio. */
function syntheticMp3(frames: Record<string, string>): Blob {
  const body = Object.entries(frames).flatMap(([id, text]) => textFrame(id, text))
  const tag = [...latin1('ID3'), 3, 0, 0, ...syncsafe(body.length), ...body]
  const mpegFrame = [0xff, 0xfb, 0x90, 0x00, ...Array.from({ length: 413 }, () => 0)]
  const audio = Array.from({ length: 4 }, () => mpegFrame).flat()
  return new Blob([new Uint8Array([...tag, ...audio])], { type: 'audio/mpeg' })
}

describe('readSongTags', () => {
  it('lê o título (TIT2) e os autores (TCOM) de um MP3', async () => {
    const blob = syntheticMp3({ TIT2: 'Hino Nacional', TCOM: 'Francisco Manuel da Silva' })
    expect(await readSongTags(blob)).toEqual({ title: 'Hino Nacional', authors: 'Francisco Manuel da Silva' })
  })

  it('só o título: autores vazios; só os autores: título vazio', async () => {
    expect(await readSongTags(syntheticMp3({ TIT2: 'Só título' }))).toEqual({ title: 'Só título', authors: '' })
    expect(await readSongTags(syntheticMp3({ TCOM: 'Só autor' }))).toEqual({ title: '', authors: 'Só autor' })
  })

  it('MP3 sem etiquetas: null', async () => {
    expect(await readSongTags(syntheticMp3({}))).toBeNull()
  })

  it('bytes que não são áudio: null, sem lançar', async () => {
    const garbage = new Blob([new Uint8Array([1, 2, 3, 250, 251, 7, 7, 7])])
    expect(await readSongTags(garbage)).toBeNull()
    expect(await readSongTags(new Blob([]))).toBeNull()
  })
})

describe('songFieldsFromTags (preenchimento na importação)', () => {
  it('sem etiquetas: não preenche nada', () => {
    expect(songFieldsFromTags(null)).toEqual({})
  })

  it('com etiquetas: título e autores da faixa ou do efeito', () => {
    expect(songFieldsFromTags({ title: 'Hino', authors: 'A / B' })).toEqual({ songTitle: 'Hino', songAuthors: 'A / B' })
  })
})

describe('songFieldsOnReplace (trocar o áudio de faixa ou efeito que já existe)', () => {
  it('com etiquetas: o título e os autores do arquivo novo substituem os antigos', () => {
    expect(songFieldsOnReplace({ title: 'Valsa', authors: 'C' })).toEqual({ songTitle: 'Valsa', songAuthors: 'C' })
  })

  it('sem etiquetas (ou leitura que falhou): os dois ficam vazios, para não sobrar a música antiga', () => {
    expect(songFieldsOnReplace(null)).toEqual({ songTitle: '', songAuthors: '' })
  })
})
