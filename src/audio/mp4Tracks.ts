// Faixas de um vídeo MP4, M4V ou MOV (testado em tests/mp4Tracks.test.ts): diz se o arquivo tem som
// sem decodificar nada. Lê só os cabeçalhos das caixas de topo (o "mdat", com o vídeo, é pulado) e o
// índice "moov" inteiro; em cada faixa, moov → trak → mdia → hdlr traz o tipo dela ('soun' = áudio,
// 'vide' = vídeo). O MOV (QuickTime) usa as mesmas caixas, com o tipo no mesmo lugar.

/** Lê os bytes [start, end) do arquivo. */
export type ByteReader = (start: number, end: number) => Promise<Uint8Array>

/** Índice (moov) maior que isto não é lido: arquivo fora do comum, a decodificação decide. */
const MAX_MOOV_BYTES = 64 * 1024 * 1024
/** Caixas de topo conferidas, no máximo: um arquivo estranho não prende a importação. */
const MAX_TOP_BOXES = 1000

interface BoxHeader {
  type: string
  /** Tamanho do cabeçalho (8, ou 16 com o tamanho de 64 bits). */
  header: number
  /** Tamanho da caixa inteira, cabeçalho incluído. */
  size: number
}

/** Tipo de caixa: quatro caracteres visíveis (ASCII, ou o © do QuickTime). Outra coisa = não é MP4/MOV. */
const isFourcc = (type: string): boolean => /^[\x20-\x7e\xa9]{4}$/.test(type)

/** Cabeçalho da caixa que começa em `bytes[at]`; `room` = bytes até o fim de quem a contém. */
function readHeader(bytes: Uint8Array, at: number, room: number): BoxHeader | null {
  if (room < 8 || bytes.length < at + 8) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset + at)
  const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7])
  let size = view.getUint32(0)
  let header = 8
  if (size === 1) {
    // Tamanho de 64 bits logo depois do tipo (caixa de mais de 4 GB, ou gravada assim).
    if (room < 16 || bytes.length < at + 16) return null
    size = view.getUint32(8) * 2 ** 32 + view.getUint32(12)
    header = 16
  } else if (size === 0) {
    size = room // vai até o fim de quem a contém
  }
  if (!isFourcc(type) || size < header || size > room) return null
  return { type, header, size }
}

/** Caixas filhas de [start, end) de `bytes`, ou `null` se alguma está quebrada. */
function children(bytes: Uint8Array, start: number, end: number): (BoxHeader & { at: number })[] | null {
  const found: (BoxHeader & { at: number })[] = []
  for (let at = start; at < end; ) {
    const box = readHeader(bytes, at, end - at)
    if (!box) return null
    found.push({ ...box, at })
    at += box.size
  }
  return found
}

/** Tipo da faixa (o "handler" de mdia/hdlr) de uma caixa trak; `null` se ela não diz. */
function trackKind(bytes: Uint8Array, trak: BoxHeader & { at: number }): string | null {
  const mdia = children(bytes, trak.at + trak.header, trak.at + trak.size)?.find((box) => box.type === 'mdia')
  if (!mdia) return null
  const hdlr = children(bytes, mdia.at + mdia.header, mdia.at + mdia.size)?.find((box) => box.type === 'hdlr')
  // hdlr: versão e flags (4 bytes), tipo do componente (4; "mhlr" no MOV) e o tipo da faixa (4).
  const kindAt = hdlr ? hdlr.at + hdlr.header + 8 : -1
  if (!hdlr || kindAt + 4 > hdlr.at + hdlr.size) return null
  return String.fromCharCode(bytes[kindAt], bytes[kindAt + 1], bytes[kindAt + 2], bytes[kindAt + 3])
}

/**
 * Tipos das faixas do arquivo ('soun', 'vide'...), na ordem do índice; lista vazia = índice sem
 * nenhuma faixa. `null` = não deu para saber (não parece MP4/MOV, está danificado, alguma faixa não
 * diz o tipo ou o índice é grande demais): quem chama segue e a decodificação decide.
 */
export async function readTrackKinds(read: ByteReader, fileSize: number): Promise<string[] | null> {
  let offset = 0
  for (let count = 0; offset < fileSize && count < MAX_TOP_BOXES; count++) {
    const head = await read(offset, Math.min(fileSize, offset + 16))
    const box = readHeader(head, 0, fileSize - offset)
    if (!box) return null
    if (box.type === 'moov') {
      if (box.size > MAX_MOOV_BYTES) return null
      const moov = await read(offset, offset + box.size)
      const traks = children(moov, box.header, box.size)?.filter((child) => child.type === 'trak')
      const kinds = traks?.map((trak) => trackKind(moov, trak)) ?? null
      return kinds && kinds.every((kind) => kind !== null) ? (kinds as string[]) : null
    }
    offset += box.size
  }
  return null
}

/** Leitor de um arquivo do PC (Blob/File): só os trechos pedidos saem do disco. */
export const blobReader =
  (blob: Blob): ByteReader =>
  async (start, end) =>
    new Uint8Array(await blob.slice(start, end).arrayBuffer())
