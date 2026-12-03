import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { crc32 } from '../src/backup/crc32'
import { exportProjectZip, prepareBackup } from '../src/backup/exportZip'
import { MANIFEST_PATH, assetPath, buildManifest } from '../src/backup/format'
import { importProjectZip } from '../src/backup/importZip'
import {
  WRITE_SLICE_BYTES,
  dosDateTime,
  writeParts,
  writeToWritable,
  zipLayout,
  zipSize,
  type ZipEntry,
  type ZipPart,
} from '../src/backup/zipWriter'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import type { AssetRecord } from '../src/domain/types'
import { getProjectAssets, putAsset, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { getProject, saveProject } from '../src/persistence/projectRepo'

const bytes = async (part: ZipPart): Promise<number[]> => [...new Uint8Array(part instanceof Blob ? await part.arrayBuffer() : part)]
const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value) as Uint8Array<ArrayBuffer>

function entry(name: string, data: ZipPart): ZipEntry {
  return { name, data, crc: 0, date: new Date(2026, 11, 3, 14, 32, 50) }
}

async function withCrc(e: ZipEntry): Promise<ZipEntry> {
  return { ...e, crc: crc32(new Uint8Array(await bytes(e.data))) }
}

function record(id: string, projectId: string, name: string, data: number[]): AssetRecord {
  return {
    id,
    projectId,
    name,
    mimeType: 'audio/mpeg',
    size: data.length,
    duration: 3,
    createdAt: Date.UTC(2026, 10, 20, 12),
    loudness: null,
    blob: new Blob([new Uint8Array(data)], { type: 'audio/mpeg' }),
  }
}

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('escritor de ZIP (STORE)', () => {
  it('o JSZip lê, com CRC conferido, nomes com acento (UTF-8) e o conteúdo intacto', async () => {
    const audio = new Blob([new Uint8Array([9, 8, 7, 6, 5])])
    const entries = await Promise.all([
      withCrc(entry('stagecue.json', text('{"evento":"Formatura São José"}'))),
      withCrc(entry('audio/Hino — São João.mp3', audio)),
      withCrc(entry('audio/vazio.bin', new Blob([]))),
    ])
    const layout = zipLayout(entries)
    const blob = new Blob(layout.parts)

    expect(blob.size).toBe(layout.size)
    expect(zipSize(entries.map((e) => ({ name: e.name, size: e.data instanceof Blob ? e.data.size : e.data.byteLength })))).toBe(layout.size)
    // O Blob do áudio entra no zip como está: nada é copiado para a memória.
    expect(layout.parts).toContain(audio)

    const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true })
    expect(Object.keys(zip.files).sort()).toEqual(['audio/Hino — São João.mp3', 'audio/vazio.bin', 'stagecue.json'])
    expect(await zip.file('stagecue.json')?.async('string')).toBe('{"evento":"Formatura São José"}')
    expect([...((await zip.file('audio/Hino — São João.mp3')?.async('uint8array')) ?? [])]).toEqual([9, 8, 7, 6, 5])
    expect((await zip.file('audio/vazio.bin')?.async('uint8array'))?.length).toBe(0)
  })

  it('cabeçalhos: versão 2.0, nomes em UTF-8 (bit 11), sem compressão; fim do arquivo com a contagem certa', async () => {
    const layout = zipLayout([await withCrc(entry('ç.txt', text('oi')))])
    const data = new Uint8Array(await new Blob(layout.parts).arrayBuffer())
    const view = new DataView(data.buffer)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    expect(view.getUint16(4, true)).toBe(20)
    expect(view.getUint16(6, true)).toBe(0x0800)
    expect(view.getUint16(8, true)).toBe(0)
    expect(view.getUint32(14, true)).toBe(crc32(text('oi')))
    const end = data.length - 22
    expect(view.getUint32(end, true)).toBe(0x06054b50)
    expect(view.getUint16(end + 10, true)).toBe(1)
  })

  it('CRC errado no cabeçalho: o JSZip (e o import do app) recusa', async () => {
    const layout = zipLayout([{ ...entry('a.bin', text('abc')), crc: 123 }])
    await expect(JSZip.loadAsync(await new Blob(layout.parts).arrayBuffer(), { checkCRC32: true })).rejects.toThrow(/crc32/i)
  })

  it('data DOS (hora local, segundos de 2 em 2) e os limites do formato', () => {
    expect(dosDateTime(new Date(2026, 11, 3, 14, 32, 51))).toEqual({
      time: (14 << 11) | (32 << 5) | 25,
      date: (46 << 9) | (12 << 5) | 3,
    })
    expect(dosDateTime(new Date(1970, 0, 1))).toEqual({ time: 0, date: (1 << 5) | 1 })
    expect(dosDateTime(new Date(Number.NaN))).toEqual({ time: 0, date: (1 << 5) | 1 })
    expect(dosDateTime(new Date(2200, 0, 1)).date).toBe((127 << 9) | (12 << 5) | 31)
  })
})

describe('gravação em fluxo', () => {
  it('áudio grande vai em fatias (sem copiar o arquivo); o total e o progresso batem', async () => {
    const big = new Blob([new Uint8Array(WRITE_SLICE_BYTES + 10).fill(7)])
    const written: number[] = []
    let last = 0
    await writeParts(
      { write: async (data) => void written.push(data instanceof Blob ? data.size : data.byteLength) },
      [text('cabeçalho'), big],
      { onProgress: (done, total) => (last = done / total) },
    )
    expect(written).toEqual([text('cabeçalho').byteLength, WRITE_SLICE_BYTES, 10])
    expect(last).toBe(1)
  })

  it('interrompida no meio: para na hora, descarta o que gravou e não fecha (o arquivo anterior fica)', async () => {
    const controller = new AbortController()
    const calls: string[] = []
    const writable = {
      write: async () => {
        calls.push('write')
        controller.abort()
      },
      close: async () => void calls.push('close'),
      abort: async () => void calls.push('abort'),
    }
    await expect(writeToWritable(writable, [text('a'), text('b'), text('c')], { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(calls).toEqual(['write', 'abort'])
  })

  it('falha de gravação (disco cheio): descarta o temporário e repassa o erro', async () => {
    const calls: string[] = []
    const full = new DOMException('sem espaço', 'QuotaExceededError')
    const writable = {
      write: async () => {
        throw full
      },
      close: async () => void calls.push('close'),
      abort: async () => void calls.push('abort'),
    }
    await expect(writeToWritable(writable, [text('a')])).rejects.toBe(full)
    expect(calls).toEqual(['abort'])
  })
})

describe('backup do app com o escritor novo', () => {
  it('ida e volta: zip novo → JSZip com CRC → import do app (manifesto, áudios, nomes com acento)', async () => {
    const project = createProject('Formatura São José — 9º ano')
    project.cues.push(
      createCue({ name: 'Entrada dos formandos', assetId: 'a1', note: 'Quando o diretor chamar a turma', trimIn: 1.5 }),
      createCue({ name: 'Valsa — Danúbio Azul', assetId: 'a2', volume: 1.2 }),
    )
    project.pads.push(createPad('A', 0, { name: 'Aplausos', assetId: 'a3' }))
    await saveProject(project)
    await putAsset(record('a1', project.id, 'Entrada — São João.mp3', [1, 2, 3, 4]))
    await putAsset(record('a2', project.id, 'Música. Final', [5, 6, 7])) // "extensão" estranha: vai como está
    await putAsset(record('a3', project.id, 'Palmas ção.wav', [8]))

    const blob = await exportProjectZip(project.id)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true })
    expect(Object.keys(zip.files).sort()).toEqual(
      ['audio/a1.mp3', 'audio/a2. final', 'audio/a3.wav', MANIFEST_PATH].sort(),
    )
    const manifest = JSON.parse((await zip.file(MANIFEST_PATH)?.async('string')) ?? '{}')
    expect(manifest.project.name).toBe('Formatura São José — 9º ano')
    expect(manifest.assets.map((a: { name: string }) => a.name).sort()).toEqual(
      ['Entrada — São João.mp3', 'Música. Final', 'Palmas ção.wav'].sort(),
    )

    const result = await importProjectZip(blob)
    expect(result).toMatchObject({ audioCount: 3, missingAudio: 0 })
    const imported = await getProject(result.project.id)
    expect(imported?.name).toBe('Formatura São José — 9º ano (2)')
    expect(imported?.cues.map((c) => c.name)).toEqual(['Entrada dos formandos', 'Valsa — Danúbio Azul'])
    expect(imported?.cues[0]).toMatchObject({ note: 'Quando o diretor chamar a turma', trimIn: 1.5 })
    const assets = await getProjectAssets(result.project.id)
    const audioOf = (id: string | null | undefined) => assets.find((a) => a.id === id)
    expect(audioOf(imported?.cues[0].assetId)?.name).toBe('Entrada — São João.mp3')
    expect(await bytes(audioOf(imported?.cues[0].assetId)?.blob ?? new Blob())).toEqual([1, 2, 3, 4])
    expect(await bytes(audioOf(imported?.cues[1].assetId)?.blob ?? new Blob())).toEqual([5, 6, 7])
    expect(await bytes(audioOf(imported?.pads[0].assetId)?.blob ?? new Blob())).toEqual([8])
  })

  it('o tamanho exato sai antes de gravar; evento que não existe dá null', async () => {
    const project = createProject('Ensaio')
    project.cues.push(createCue({ name: 'A', assetId: 'a1' }))
    await saveProject(project)
    await putAsset(record('a1', project.id, 'a.mp3', [1, 2, 3]))
    const bundle = await prepareBackup(project.id)
    expect(bundle?.size).toBe(new Blob(bundle?.parts).size)
    expect(bundle?.project.id).toBe(project.id)
    expect(await prepareBackup('nao-existe')).toBeNull()
    await expect(exportProjectZip('nao-existe')).rejects.toThrow('Evento não encontrado')
  })

  it('backup antigo feito pelo JSZip (manifesto DEFLATE) continua importando', async () => {
    const project = createProject('Formatura antiga')
    project.cues.push(createCue({ name: 'Hino', assetId: 'a1' }))
    const old = record('a1', project.id, 'Hino Nacional.mp3', [4, 4, 4])
    const zip = new JSZip()
    zip.file(MANIFEST_PATH, JSON.stringify(buildManifest(project, [toAssetMeta(old)]), null, 2), { compression: 'DEFLATE' })
    zip.file(assetPath(old), new Uint8Array([4, 4, 4]), { binary: true, compression: 'STORE', date: new Date(old.createdAt) })

    const result = await importProjectZip(await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' }))

    expect(result).toMatchObject({ audioCount: 1, missingAudio: 0 })
    expect(result.project.name).toBe('Formatura antiga')
    const [audio] = await getProjectAssets(result.project.id)
    expect(await bytes(audio.blob)).toEqual([4, 4, 4])
  })
})
