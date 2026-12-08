import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { exportProjectZip } from '../src/backup/exportZip'
import {
  MANIFEST_PATH,
  backupFileName,
  buildManifest,
  parseManifest,
  remapForImport,
  uniqueName,
} from '../src/backup/format'
import { importProjectZip } from '../src/backup/importZip'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import { createStepCue } from '../src/domain/steps'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import type { AssetRecord, AssetRhythm } from '../src/domain/types'
import { getProjectAssets, putAsset, saveAssetRhythm, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb, getDb } from '../src/persistence/db'
import { getProject, listProjects, saveProject } from '../src/persistence/projectRepo'

const PATTERN = [11, 22, 33, 44, 55, 66, 77, 88]

function record(id: string, projectId: string, bytes: number[]): AssetRecord {
  return {
    id,
    projectId,
    name: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    size: bytes.length,
    duration: 3,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array(bytes)], { type: 'audio/mpeg' }),
  }
}

const bytesOf = async (blob: Blob): Promise<number[]> => [...new Uint8Array(await blob.arrayBuffer())]

function indexOfBytes(haystack: Uint8Array, needle: readonly number[]): number {
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((b, j) => haystack[i + j] === b)) return i
  }
  return -1
}

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('formato do backup', () => {
  it('nome do arquivo: sem acentos nem símbolos, com a data do dia', () => {
    expect(backupFileName('Formatura São José — 9º Ano', new Date(2026, 11, 2))).toBe(
      'formatura-sao-jose-9-ano-2026-12-02.gostage.zip',
    )
    expect(backupFileName('***', new Date(2026, 0, 5))).toBe('evento-2026-01-05.gostage.zip')
  })

  it('o formato por dentro não mudou com o nome do app (a 0.4.0 lê as cópias novas e vice-versa)', () => {
    const manifest = buildManifest(createProject('Formatura'), [])
    expect(MANIFEST_PATH).toBe('stagecue.json')
    expect(manifest).toMatchObject({ format: 'stagecue-backup', app: 'StageCue' })
  })

  it('nome repetido ganha número', () => {
    expect(uniqueName('Formatura', ['Ensaio'])).toBe('Formatura')
    expect(uniqueName('Formatura', ['Formatura', 'Formatura (2)'])).toBe('Formatura (3)')
  })

  it('manifesto montado e relido fica igual', () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1', volume: 1.2 }))
    const manifest = buildManifest(project, [toAssetMeta(record('a1', project.id, [1]))], new Date(Date.UTC(2026, 11, 2)))
    expect(parseManifest(JSON.parse(JSON.stringify(manifest)))).toEqual({ ok: true, manifest })
  })

  it('recusa o que não é backup, versão mais nova e evento danificado', () => {
    const good = JSON.parse(JSON.stringify(buildManifest(createProject('X'), [])))
    expect(parseManifest(null)).toEqual({ ok: false, error: expect.stringContaining('não é uma cópia de segurança') })
    expect(parseManifest({ ...good, format: 'outro' })).toEqual({ ok: false, error: expect.stringContaining('não é uma cópia de segurança') })
    expect(parseManifest({ ...good, version: 99 })).toEqual({ ok: false, error: expect.stringContaining('mais nova') })
    expect(parseManifest({ ...good, project: { ...good.project, schemaVersion: 2 } })).toEqual({
      ok: false,
      error: expect.stringContaining('mais nova'),
    })
    expect(parseManifest({ ...good, project: 'lixo' })).toEqual({ ok: false, error: expect.stringContaining('danificado') })
  })

  it('caminhos fora de audio/, tipos que não são áudio e ids repetidos não passam', () => {
    const good = JSON.parse(JSON.stringify(buildManifest(createProject('X'), [])))
    const parsed = parseManifest({
      ...good,
      assets: [
        { id: 'a', name: 'a.mp3', path: '../../evil.mp3' },
        { id: 'b', name: 'b.mp3', path: 'audio/sub/b.mp3' },
        { id: 'b2', name: 'b.mp3', path: 'audio/..' },
        { id: 'c', name: ' c.mp3 ', path: 'audio/c.mp3', mimeType: 'text/html', size: -5, duration: 'x' },
        { id: 'c', name: 'dup.mp3', path: 'audio/dup.mp3' },
      ],
    })
    expect(parsed.ok && parsed.manifest.assets).toEqual([
      { id: 'c', name: 'c.mp3', mimeType: 'audio/mpeg', size: 0, duration: 0, loudness: null, path: 'audio/c.mp3' },
    ])
  })

  it('volume medido vai no manifesto; cópia antiga (sem o campo) ou valor estranho volta como "não medido"', () => {
    const good = JSON.parse(JSON.stringify(buildManifest(createProject('X'), [])))
    const parsed = parseManifest({
      ...good,
      assets: [
        { id: 'a', name: 'a.mp3', path: 'audio/a.mp3', loudness: { status: 'measured', lufs: -14.2, peak: -1.1 } },
        { id: 'b', name: 'b.mp3', path: 'audio/b.mp3' },
        { id: 'c', name: 'c.mp3', path: 'audio/c.mp3', loudness: { status: 'measured', lufs: 'alto', peak: 0 } },
        { id: 'd', name: 'd.mp3', path: 'audio/d.mp3', loudness: { status: 'tooLong' } },
      ],
    })
    expect(parsed.ok && parsed.manifest.assets.map((a) => a.loudness)).toEqual([
      { status: 'measured', lufs: -14.2, peak: -1.1 },
      null,
      null,
      { status: 'tooLong' },
    ])
  })

  it('importar troca todos os ids e solta a referência a áudio que não veio', () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }), createCue({ name: 'Sumiu', assetId: 'zz' }))
    project.pads.push(createPad('A', 0, { name: 'Aplausos', assetId: 'a1' }))
    const [entry] = buildManifest(project, [toAssetMeta(record('a1', project.id, [1]))]).assets

    const { project: copy, assetIdMap } = remapForImport(project, [entry], ['Formatura'], 5)
    const newAssetId = assetIdMap.get('a1')

    expect(newAssetId).toBeTruthy()
    expect(newAssetId).not.toBe('a1')
    expect(copy.id).not.toBe(project.id)
    expect(copy).toMatchObject({ name: 'Formatura (2)', createdAt: 5, updatedAt: 5 })
    expect(copy.cues.map((c) => c.assetId)).toEqual([newAssetId, null])
    expect(copy.cues[0].id).not.toBe(project.cues[0].id)
    expect(copy.pads[0]).toMatchObject({ assetId: newAssetId, bank: 'A', slot: 0, name: 'Aplausos' })
    expect(copy.pads[0].id).not.toBe(project.pads[0].id)
  })
})

describe('importar com passos', () => {
  it('importar a cópia: o Volume aponta para o id novo da música; alvo apagado continua apagado, não vira null', () => {
    const project = createProject('Formatura')
    const song = createCue({ name: 'Hino', assetId: 'a1' })
    const volume = (target: string | null) =>
      createCue({ ...createStepCue('volume'), step: { kind: 'volume', target, level: 0.3, seconds: 3, stopAtZero: true } })
    project.cues.push(song, volume(song.id), volume('musica-apagada'), volume(null))
    const { project: copy } = remapForImport(project, [], [], 5)
    const targets = copy.cues.slice(1).map((c) => (c.step?.kind === 'volume' ? c.step.target : 'x'))
    expect(copy.cues[0].id).not.toBe(song.id)
    expect(targets).toEqual([copy.cues[0].id, 'musica-apagada', null])
  })
})

describe('contagem de faixas do evento', () => {
  it('listProjects: cueCount não conta passos', async () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Hino' }), createCue({ ...createStepCue('wait') }), createCue({ ...createStepCue('volume') }))
    await saveProject(project)
    expect((await listProjects())[0]).toMatchObject({ cueCount: 1 })
  })
})

describe('exportar e importar .gostage.zip', () => {
  it('ida e volta: cópia fiel com áudios intactos, ids novos e o original preservado', async () => {
    const project = createProject('Formatura 2026')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1', volume: 1.2, trimIn: 2, loop: true }))
    project.pads.push(createPad('B', 3, { name: 'Sino', assetId: 'a2', mode: 'retrigger' }))
    await saveProject(project)
    await putAsset(record('a1', project.id, [1, 2, 3, 4]))
    await putAsset(record('a2', project.id, [5, 6]))
    await putAsset(record('sobra', project.id, [9, 9, 9])) // nenhuma cue usa: fica fora do backup

    const blob = await exportProjectZip(project.id)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const files = Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name)
    expect(files.sort()).toEqual(['audio/a1.mp3', 'audio/a2.mp3', MANIFEST_PATH])

    const result = await importProjectZip(blob)
    expect(result).toMatchObject({ audioCount: 2, missingAudio: 0 })

    const imported = await getProject(result.project.id)
    expect(imported?.name).toBe('Formatura 2026 (2)')
    expect(imported?.cues[0]).toMatchObject({ name: 'Entrada', volume: 1.2, trimIn: 2, loop: true })
    expect(imported?.pads[0]).toMatchObject({ name: 'Sino', bank: 'B', slot: 3, mode: 'retrigger' })

    const assets = await getProjectAssets(result.project.id)
    expect(assets).toHaveLength(2)
    const cueAudio = assets.find((a) => a.id === imported?.cues[0].assetId)
    const padAudio = assets.find((a) => a.id === imported?.pads[0].assetId)
    expect(cueAudio && (await bytesOf(cueAudio.blob))).toEqual([1, 2, 3, 4])
    expect(padAudio && (await bytesOf(padAudio.blob))).toEqual([5, 6])
    expect(cueAudio?.mimeType).toBe('audio/mpeg')

    expect((await listProjects()).map((p) => p.name).sort()).toEqual(['Formatura 2026', 'Formatura 2026 (2)'])
    expect(await getProjectAssets(project.id)).toHaveLength(3)
  })

  it('ida e volta: o volume medido viaja com o áudio (importar não mede de novo) e o ajuste do evento também', async () => {
    const project = createProject('Formatura')
    project.settings.levelMusic = false
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }), createCue({ name: 'Hino', assetId: 'a2' }))
    await saveProject(project)
    await putAsset({ ...record('a1', project.id, [1, 2]), loudness: { status: 'measured', lufs: -9.8, peak: -0.3 } })
    await putAsset(record('a2', project.id, [3])) // ainda não medido

    const result = await importProjectZip(await exportProjectZip(project.id))

    const imported = await getProject(result.project.id)
    const assets = await getProjectAssets(result.project.id)
    const audioOf = (index: number) => assets.find((a) => a.id === imported?.cues[index].assetId)
    expect(audioOf(0)?.loudness).toEqual({ status: 'measured', lufs: -9.8, peak: -0.3 })
    expect(audioOf(1)?.loudness).toBeNull()
    expect(imported?.settings.levelMusic).toBe(false)

    // O volume do manifesto foi gravado na store da análise; o registro do áudio leva só o arquivo.
    const db = await getDb()
    const measuredId = audioOf(0)?.id ?? ''
    expect(await db.get('analysis', measuredId)).toEqual({ loudness: { status: 'measured', lufs: -9.8, peak: -0.3 }, waveform: null })
    expect(await db.get('analysis', audioOf(1)?.id ?? '')).toBeUndefined()
    expect(Object.keys((await db.get('assets', measuredId)) ?? {})).not.toContain('loudness')
  })

  it('cópia feita na 0.2.0 (sem o ajuste "Nivelar o volume") entra com o nivelamento desligado', async () => {
    const project = createProject('Formatura 0.2.0')
    const manifest = JSON.parse(JSON.stringify(buildManifest(project, [])))
    delete manifest.project.settings.levelMusic
    const zip = new JSZip()
    zip.file(MANIFEST_PATH, JSON.stringify(manifest))

    const result = await importProjectZip(await zip.generateAsync({ type: 'blob' }))

    expect(result.project.settings.levelMusic).toBe(false)
    expect((await getProject(result.project.id))?.settings.levelMusic).toBe(false)
  })

  it('evento novo exportado e importado continua nivelando', async () => {
    const project = createProject('Formatura 0.3.0')
    await saveProject(project)
    const result = await importProjectZip(await exportProjectZip(project.id))
    expect((await getProject(result.project.id))?.settings.levelMusic).toBe(true)
  })

  it('a forma de onda não vai no backup (o manifesto copia campo a campo) e é recalculada depois de importar', async () => {
    const waveform = { duration: 3, peak: new Uint8Array(400).fill(200), rms: new Uint8Array(400).fill(150) }
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }))
    await saveProject(project)
    await putAsset({ ...record('a1', project.id, [1, 2]), loudness: { status: 'measured', lufs: -14, peak: -1 }, waveform })

    const blob = await exportProjectZip(project.id)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const text = (await zip.file(MANIFEST_PATH)?.async('string')) ?? ''
    expect(text).not.toMatch(/waveform|"peak":\s*\{|"rms"/)
    expect(Object.keys(JSON.parse(text).assets[0]).sort()).toEqual(['duration', 'id', 'loudness', 'mimeType', 'name', 'path', 'size'])
    expect(Object.keys(buildManifest(project, [toAssetMeta({ ...record('a1', project.id, [1]), waveform })]).assets[0])).not.toContain(
      'waveform',
    )

    const result = await importProjectZip(blob)
    const [imported] = await getProjectAssets(result.project.id)
    expect(toAssetMeta(imported)).toMatchObject({ loudness: { status: 'measured', lufs: -14, peak: -1 }, waveform: null })
  })

  it('o ritmo não vai no backup (volta como "não analisado") e a opção Troca inteligente vai', async () => {
    const rhythm: AssetRhythm = {
      status: 'analyzed',
      version: RHYTHM_VERSION,
      beats: Float32Array.from([0.5, 1, 1.5, 2]),
      downbeats: Float32Array.from([0.5]),
      strength: Uint8Array.from([200, 100, 120, 90]),
    }
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1', autoFollow: true, smartFollow: true }))
    await saveProject(project)
    await putAsset(record('a1', project.id, [1, 2]))
    expect(await saveAssetRhythm('a1', rhythm)).toBe(true)

    const blob = await exportProjectZip(project.id)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const text = (await zip.file(MANIFEST_PATH)?.async('string')) ?? ''
    expect(text).not.toMatch(/rhythm|beats|downbeats/)
    expect(Object.keys(JSON.parse(text).assets[0])).not.toContain('rhythm')
    expect(Object.keys(buildManifest(project, [{ ...toAssetMeta(record('a1', project.id, [1])), rhythm }]).assets[0])).not.toContain('rhythm')

    const result = await importProjectZip(blob)
    const [imported] = await getProjectAssets(result.project.id)
    expect(toAssetMeta(imported).rhythm).toBeNull()
    expect((await getProject(result.project.id))?.cues[0]).toMatchObject({ autoFollow: true, smartFollow: true })
  })

  it('áudio ausente no zip: a cue fica sem áudio e o resto do evento entra', async () => {
    const project = createProject('Ensaio')
    project.cues.push(createCue({ name: 'A', assetId: 'a1' }), createCue({ name: 'B', assetId: 'a2' }))
    const metas = [record('a1', project.id, [1, 2]), record('a2', project.id, [3])].map(toAssetMeta)
    const zip = new JSZip()
    zip.file(MANIFEST_PATH, JSON.stringify(buildManifest(project, metas)))
    zip.file('audio/a1.mp3', new Uint8Array([1, 2]))

    const result = await importProjectZip(await zip.generateAsync({ type: 'blob' }))

    expect(result).toMatchObject({ audioCount: 1, missingAudio: 1 })
    expect(result.project.cues.map((c) => c.assetId === null)).toEqual([false, true])
  })

  it('aceita o backup descompactado e zipado de novo (tudo dentro de uma pasta)', async () => {
    const project = createProject('Rezipado')
    project.cues.push(createCue({ name: 'A', assetId: 'a1' }))
    const zip = new JSZip()
    zip.file(`formatura/${MANIFEST_PATH}`, JSON.stringify(buildManifest(project, [toAssetMeta(record('a1', project.id, [7]))])))
    zip.file('formatura/audio/a1.mp3', new Uint8Array([7]))

    const result = await importProjectZip(await zip.generateAsync({ type: 'blob' }))

    expect(result).toMatchObject({ audioCount: 1, missingAudio: 0 })
  })

  it('arquivo danificado na cópia é recusado inteiro, sem gravar nada', async () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }))
    await saveProject(project)
    await putAsset(record('a1', project.id, PATTERN))
    const bytes = new Uint8Array(await (await exportProjectZip(project.id)).arrayBuffer())
    const at = indexOfBytes(bytes, PATTERN)
    expect(at).toBeGreaterThan(0)
    bytes[at + 3] ^= 0xff

    await expect(importProjectZip(new Blob([bytes]))).rejects.toThrow('corrompida')
    expect(await listProjects()).toHaveLength(1)
  })

  it('arquivo que não é backup: mensagem clara e nada gravado', async () => {
    await expect(importProjectZip(new Blob(['não sou um zip']))).rejects.toThrow('não é um .zip')
    const other = new JSZip()
    other.file('fotos/1.txt', 'oi')
    await expect(importProjectZip(await other.generateAsync({ type: 'blob' }))).rejects.toThrow(
      'não é uma cópia de segurança do GoStage',
    )
    const broken = new JSZip()
    broken.file(MANIFEST_PATH, '{ quebrado')
    await expect(importProjectZip(await broken.generateAsync({ type: 'blob' }))).rejects.toThrow('índice da cópia de segurança')
    expect(await listProjects()).toEqual([])
  })

  it('importa a cópia nova (.gostage.zip) e a antiga da 0.4.0 (.stagecue.zip): o app lê pelo conteúdo', async () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }))
    await saveProject(project)
    await putAsset(record('a1', project.id, [1, 2, 3]))
    const exported = await exportProjectZip(project.id)
    const bytes = await exported.arrayBuffer()
    const asFile = (name: string): File => new File([bytes], name, { type: 'application/zip' })

    const fromNew = await importProjectZip(asFile(backupFileName(project.name)))
    const fromOld = await importProjectZip(asFile('formatura-2026-12-01.stagecue.zip'))

    expect(backupFileName(project.name)).toMatch(/\.gostage\.zip$/)
    expect([fromNew, fromOld].map((r) => r.audioCount)).toEqual([1, 1])
    expect((await listProjects()).map((p) => p.name).sort()).toEqual(['Formatura', 'Formatura (2)', 'Formatura (3)'])
  })
})
