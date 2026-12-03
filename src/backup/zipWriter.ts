// Escritor de ZIP só STORE (sem compressão), em fluxo. Funções puras, testadas em tests/zipWriter.test.ts.
//
// Por que não o JSZip na exportação: ele carrega todos os áudios na memória e ainda monta o zip
// inteiro num Blob (o dobro da memória). Aqui cada áudio entra no zip como o próprio Blob do
// banco, sem cópia: só os cabeçalhos (poucos bytes) ficam na memória do JS. Os áudios já vêm
// comprimidos (MP3, M4A...), então STORE não perde nada. Sem ZIP64: o teto do backup é 2 GB.

/** Pedaço do arquivo: bytes já na memória (cabeçalhos, manifesto) ou um Blob gravado como está. */
export type ZipPart = Uint8Array<ArrayBuffer> | Blob

export interface ZipEntry {
  /** Caminho dentro do zip (gravado em UTF-8, com o bit 11 ligado). */
  name: string
  data: ZipPart
  /** CRC-32 do conteúdo, calculado antes (o cabeçalho vem antes dos dados). */
  crc: number
  /** Data de modificação (hora local, formato DOS). */
  date: Date
}

export interface ZipLayout {
  /** O arquivo inteiro, na ordem: cabeçalho e dados de cada entrada, diretório central e fim. */
  parts: ZipPart[]
  /** Tamanho exato do arquivo (bytes). */
  size: number
}

const LOCAL_HEADER = 30
const CENTRAL_HEADER = 46
const END_RECORD = 22
/** Versão 2.0 do formato, sistema MS-DOS (o mais compatível). */
const VERSION = 20
/** Bit 11: nomes em UTF-8 (acentos aparecem certos no Windows e no JSZip). */
const UTF8_NAMES = 0x0800
const MAX_U16 = 0xffff
const MAX_U32 = 0xffffffff

const encoder = new TextEncoder()

export const partSize = (part: ZipPart): number => (part instanceof Blob ? part.size : part.byteLength)

/** Data e hora no formato do MS-DOS (hora local; o formato vai de 1980 a 2107, segundos de 2 em 2). */
export function dosDateTime(when: Date): { time: number; date: number } {
  const year = when.getFullYear()
  if (!Number.isFinite(when.getTime()) || year < 1980) return { time: 0, date: (1 << 5) | 1 }
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 }
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  }
}

/** Tamanho exato do zip, sem montar nada: confere o limite antes de ler qualquer áudio. */
export function zipSize(entries: readonly { name: string; size: number }[]): number {
  let total = END_RECORD
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name).length
    total += LOCAL_HEADER + CENTRAL_HEADER + 2 * nameBytes + entry.size
  }
  return total
}

/** Campos comuns ao cabeçalho local e ao do diretório central (a partir de "versão necessária"). */
function writeCommon(view: DataView, at: number, entry: ZipEntry, size: number, nameLength: number): void {
  const { time, date } = dosDateTime(entry.date)
  view.setUint16(at, VERSION, true)
  view.setUint16(at + 2, UTF8_NAMES, true)
  view.setUint16(at + 4, 0, true) // método 0 = STORE
  view.setUint16(at + 6, time, true)
  view.setUint16(at + 8, date, true)
  view.setUint32(at + 10, entry.crc >>> 0, true)
  view.setUint32(at + 14, size, true) // tamanho comprimido = original (STORE)
  view.setUint32(at + 18, size, true)
  view.setUint16(at + 22, nameLength, true)
  view.setUint16(at + 24, 0, true) // sem campo extra
}

/**
 * Monta o zip: os dados de cada entrada entram como estão (o Blob do áudio não é copiado).
 * `new Blob(parts)` é o arquivo pronto para download; `writeParts` grava as partes num arquivo.
 */
export function zipLayout(entries: readonly ZipEntry[]): ZipLayout {
  if (entries.length > MAX_U16) throw new RangeError('Arquivos demais para um zip sem ZIP64.')
  const parts: ZipPart[] = []
  const central: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  let centralSize = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const size = partSize(entry.data)
    if (name.length > MAX_U16 || size > MAX_U32 || offset > MAX_U32) {
      throw new RangeError('O zip passaria do limite de 4 GB do formato.')
    }

    const local = new Uint8Array(LOCAL_HEADER + name.length)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    writeCommon(localView, 4, entry, size, name.length)
    local.set(name, LOCAL_HEADER)

    const record = new Uint8Array(CENTRAL_HEADER + name.length)
    const view = new DataView(record.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, VERSION, true) // feito por: MS-DOS, versão 2.0
    writeCommon(view, 6, entry, size, name.length)
    // 32: comentário, 34: disco, 36: atributos internos, 38: externos (tudo 0).
    view.setUint32(42, offset, true)
    record.set(name, CENTRAL_HEADER)

    parts.push(local, entry.data)
    central.push(record)
    offset += local.length + size
    centralSize += record.length
  }
  if (offset > MAX_U32) throw new RangeError('O zip passaria do limite de 4 GB do formato.')

  const tail = new Uint8Array(centralSize + END_RECORD)
  let at = 0
  for (const record of central) {
    tail.set(record, at)
    at += record.length
  }
  const end = new DataView(tail.buffer, centralSize)
  end.setUint32(0, 0x06054b50, true)
  // 4: este disco, 6: disco do diretório (0).
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  // 20: sem comentário.
  parts.push(tail)
  return { parts, size: offset + tail.length }
}

/** Destino das partes: o arquivo aberto para gravação (FileSystemWritableFileStream). */
export interface ZipSink {
  write(data: ZipPart): Promise<void>
}

export interface WriteOptions {
  /** Interrompe entre um pedaço e outro (o som começou, o ao vivo entrou). */
  signal?: AbortSignal
  /** Bytes gravados até agora e o total. */
  onProgress?: (written: number, total: number) => void
}

/**
 * Áudio grande vai em fatias de 8 MB (`Blob.slice` não copia nada): assim dá para parar a cópia em
 * instantes se o som começar, sem esperar um arquivo de centenas de MB terminar de gravar.
 */
export const WRITE_SLICE_BYTES = 8 * 1024 * 1024

/** Grava as partes no destino, na ordem. Lança AbortError se o `signal` for acionado. */
export async function writeParts(sink: ZipSink, parts: readonly ZipPart[], options: WriteOptions = {}): Promise<void> {
  const { signal, onProgress } = options
  const total = parts.reduce((sum, part) => sum + partSize(part), 0)
  let written = 0
  const put = async (data: ZipPart): Promise<void> => {
    signal?.throwIfAborted()
    await sink.write(data)
    written += partSize(data)
    onProgress?.(written, total)
  }
  for (const part of parts) {
    if (part instanceof Blob && part.size > WRITE_SLICE_BYTES) {
      for (let at = 0; at < part.size; at += WRITE_SLICE_BYTES) await put(part.slice(at, at + WRITE_SLICE_BYTES))
    } else {
      await put(part)
    }
  }
  signal?.throwIfAborted()
}

/** Arquivo aberto para gravação: `close()` troca o arquivo de uma vez, `abort()` descarta o que foi gravado. */
export interface WritableLike extends ZipSink {
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
}

/**
 * Grava tudo e fecha. O Chrome grava num arquivo temporário e só troca no `close()`: se algo der
 * errado (ou a cópia for interrompida), o `abort()` descarta o temporário e o arquivo anterior,
 * bom, continua lá. Um arquivo pela metade nunca substitui o bom.
 */
export async function writeToWritable(writable: WritableLike, parts: readonly ZipPart[], options: WriteOptions = {}): Promise<void> {
  try {
    await writeParts(writable, parts, options)
    await writable.close()
  } catch (err) {
    await writable.abort(err).catch(() => undefined)
    throw err
  }
}
