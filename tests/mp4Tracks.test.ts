import { describe, expect, it } from 'vitest'
import { blobReader, readTrackKinds } from '../src/audio/mp4Tracks'

// Caixas de um MP4/MOV montadas à mão: tamanho (4 bytes), tipo (4) e o conteúdo.

type Bytes = Uint8Array<ArrayBuffer>

const ascii = (text: string): Bytes => Uint8Array.from(text, (ch) => ch.charCodeAt(0))

function join(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function box(type: string, ...content: Uint8Array[]): Bytes {
  const out = join(new Uint8Array(8), ...content)
  new DataView(out.buffer).setUint32(0, out.length)
  out.set(ascii(type), 4)
  return out
}

/** Caixa com o tamanho em 64 bits (tamanho 1 + 8 bytes depois do tipo). */
function bigBox(type: string, content: Uint8Array): Bytes {
  const out = join(new Uint8Array(16), content)
  const view = new DataView(out.buffer)
  view.setUint32(0, 1)
  out.set(ascii(type), 4)
  view.setUint32(8, 0)
  view.setUint32(12, out.length)
  return out
}

/** hdlr: versão e flags, tipo do componente ("mhlr" no MOV, zeros no MP4), tipo da faixa, reservado e nome. */
const hdlr = (kind: string, component = '\0\0\0\0'): Bytes =>
  box('hdlr', new Uint8Array(4), ascii(component), ascii(kind), new Uint8Array(12), ascii('\0'))

const trak = (kind: string, component?: string): Bytes =>
  box('trak', box('tkhd', new Uint8Array(84)), box('mdia', box('mdhd', new Uint8Array(24)), hdlr(kind, component), box('minf')))

const moov = (...traks: Uint8Array[]): Bytes => box('moov', box('mvhd', new Uint8Array(100)), ...traks)
const ftyp = box('ftyp', ascii('isom'), new Uint8Array(4), ascii('isomiso2avc1mp41'))
const mdat = (bytes: number): Bytes => box('mdat', new Uint8Array(bytes).fill(7))

/** Leitor sobre os bytes, anotando cada trecho pedido. */
function reader(bytes: Uint8Array) {
  const reads: [number, number][] = []
  return {
    reads,
    read: async (start: number, end: number): Promise<Uint8Array> => {
      reads.push([start, end])
      return bytes.slice(start, end)
    },
  }
}

const kindsOf = (bytes: Uint8Array): Promise<string[] | null> => readTrackKinds(reader(bytes).read, bytes.length)

describe('faixas de um vídeo MP4/MOV, sem decodificar', () => {
  it('MP4 com vídeo e som (índice no começo)', async () => {
    expect(await kindsOf(join(ftyp, moov(trak('vide'), trak('soun')), mdat(1000)))).toEqual(['vide', 'soun'])
  })

  it('índice no fim: pula o vídeo (mdat) lendo só os cabeçalhos', async () => {
    const file = join(ftyp, mdat(200_000), moov(trak('vide'), trak('soun')))
    const { read, reads } = reader(file)
    expect(await readTrackKinds(read, file.length)).toEqual(['vide', 'soun'])
    const moovAt = ftyp.length + 8 + 200_000
    // Cabeçalhos de 16 bytes e o índice inteiro: nada do conteúdo do mdat foi lido.
    expect(reads.every(([start, end]) => end - start <= 16 || start === moovAt)).toBe(true)
    expect(reads.reduce((total, [start, end]) => total + end - start, 0)).toBeLessThan(1000)
  })

  it('vídeo sem som: só a faixa de vídeo', async () => {
    expect(await kindsOf(join(ftyp, moov(trak('vide')), mdat(10)))).toEqual(['vide'])
  })

  it('MOV do QuickTime (componente "mhlr", sem ftyp, caixa "wide" antes)', async () => {
    const mov = join(box('wide'), mdat(500), moov(trak('vide', 'mhlr'), trak('soun', 'mhlr'), trak('tmcd', 'mhlr')))
    expect(await kindsOf(mov)).toEqual(['vide', 'soun', 'tmcd'])
  })

  it('caixa com tamanho de 64 bits e a última caixa "até o fim do arquivo" (tamanho 0)', async () => {
    const lastToEnd = mdat(300)
    new DataView(lastToEnd.buffer).setUint32(0, 0)
    expect(await kindsOf(join(ftyp, bigBox('mdat', new Uint8Array(400)), moov(trak('soun')), lastToEnd))).toEqual(['soun'])
  })

  it('índice sem nenhuma faixa: lista vazia (não tem som)', async () => {
    expect(await kindsOf(join(ftyp, moov(), mdat(10)))).toEqual([])
  })

  it('não dá para saber (null): não é MP4, sem índice, danificado ou faixa sem tipo', async () => {
    const text = ascii('isto não é um vídeo, é só um texto qualquer com mais de dezesseis bytes')
    const truncated = join(ftyp, moov(trak('soun'))).slice(0, ftyp.length + 40)
    const noMdia = join(ftyp, box('moov', box('trak', box('tkhd', new Uint8Array(84)))))
    const mdatToEnd = join(ftyp, mdat(50), moov(trak('soun')))
    new DataView(mdatToEnd.buffer).setUint32(ftyp.length, 0) // o vídeo "vai até o fim": o índice some
    for (const file of [text, new Uint8Array(0), truncated, noMdia, mdatToEnd, join(ftyp, mdat(100))]) {
      expect(await kindsOf(file)).toBeNull()
    }
  })

  it('lê um arquivo do PC (Blob) pedindo só trechos', async () => {
    const bytes = join(ftyp, mdat(5000), moov(trak('vide'), trak('soun')))
    const file = new Blob([bytes], { type: 'video/mp4' })
    expect(await readTrackKinds(blobReader(file), file.size)).toEqual(['vide', 'soun'])
  })
})
