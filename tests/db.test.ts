import { deleteDB } from 'idb'
import { afterEach, describe, expect, it } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetRecord } from '../src/domain/types'
import { getAsset, getProjectAssets, putAsset, saveAssetAnalysis, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb, getDb, getKv, setKv } from '../src/persistence/db'
import { deleteProject, getProject, listProjects, saveProject } from '../src/persistence/projectRepo'

function asset(id: string, projectId: string, bytes: number[] = [1, 2, 3]): AssetRecord {
  return {
    id,
    projectId,
    name: `${id}.wav`,
    mimeType: 'audio/wav',
    size: bytes.length,
    duration: 1.5,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }),
  }
}

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('projetos no IndexedDB', () => {
  it('salva e relê um projeto', async () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada dos formandos', volume: 1.2, trimIn: 3 }))
    await saveProject(project)
    expect(await getProject(project.id)).toEqual(project)
  })

  it('lista do mais recente para o mais antigo', async () => {
    const older = { ...createProject('Ensaio'), updatedAt: 1000 }
    const newer = { ...createProject('Formatura'), updatedAt: 2000 }
    await saveProject(older)
    await saveProject(newer)
    const list = await listProjects()
    expect(list.map((p) => p.name)).toEqual(['Formatura', 'Ensaio'])
    expect(list[0]).toMatchObject({ cueCount: 0, padCount: 0 })
  })

  it('projeto inexistente → null; versão futura → null', async () => {
    expect(await getProject('nao-existe')).toBeNull()
    const future = { ...createProject('Futuro'), schemaVersion: 99 }
    const db = await getDb()
    await db.put('projects', future as never)
    expect(await getProject(future.id)).toBeNull()
  })
})

describe('áudios (Blobs) no IndexedDB', () => {
  it('guarda o arquivo e devolve o conteúdo intacto', async () => {
    await putAsset(asset('a1', 'p1', [9, 8, 7, 6]))
    const stored = await getAsset('a1')
    expect(stored && toAssetMeta(stored)).toMatchObject({ id: 'a1', projectId: 'p1', size: 4, duration: 1.5 })
    const bytes = new Uint8Array(await (stored as AssetRecord).blob.arrayBuffer())
    expect([...bytes]).toEqual([9, 8, 7, 6])
  })

  it('volume medido fica gravado com o áudio; registro antigo (sem o campo) abre como "não medido"', async () => {
    const antigo: Partial<AssetRecord> = asset('a1', 'p1', [4, 5, 6])
    delete antigo.loudness
    await putAsset(antigo as AssetRecord)
    const stored = await getAsset('a1')
    expect(stored && toAssetMeta(stored).loudness).toBeNull()

    const loudness = { status: 'measured', lufs: -12.5, peak: -0.4 } as const
    expect(await saveAssetAnalysis('a1', { loudness, waveform: null })).toBe(true)
    const updated = await getAsset('a1')
    expect(updated && toAssetMeta(updated).loudness).toEqual(loudness)
    expect([...new Uint8Array(await (updated as AssetRecord).blob.arrayBuffer())]).toEqual([4, 5, 6]) // o arquivo não muda
    expect(await saveAssetAnalysis('sumiu', { loudness: { status: 'tooLong' }, waveform: null })).toBe(false)
  })

  it('forma de onda: ida e volta no banco (Uint8Array intacto); registro antigo abre sem ela', async () => {
    const waveform = {
      duration: 30,
      peak: Uint8Array.from({ length: 600 }, (_, i) => i % 256),
      rms: Uint8Array.from({ length: 600 }, (_, i) => (i * 7) % 256),
    }
    await putAsset(asset('antigo', 'p1'))
    const antigo = await getAsset('antigo')
    expect(antigo && toAssetMeta(antigo).waveform).toBeNull()

    await putAsset(asset('a1', 'p1', [4, 5, 6]))
    expect(await saveAssetAnalysis('a1', { loudness: { status: 'silent' }, waveform })).toBe(true)
    const stored = await getAsset('a1')
    const meta = stored && toAssetMeta(stored)
    expect(meta?.waveform?.peak).toBeInstanceOf(Uint8Array)
    expect(meta?.waveform).toEqual(waveform)
    expect(meta?.loudness).toEqual({ status: 'silent' })
    expect([...new Uint8Array(await (stored as AssetRecord).blob.arrayBuffer())]).toEqual([4, 5, 6])
  })

  it('apagar o projeto apaga os áudios dele (e só os dele)', async () => {
    const p1 = createProject('Evento 1')
    const p2 = createProject('Evento 2')
    await saveProject(p1)
    await saveProject(p2)
    await putAsset(asset('a1', p1.id))
    await putAsset(asset('a2', p1.id))
    await putAsset(asset('b1', p2.id))

    await deleteProject(p1.id)

    expect(await getProject(p1.id)).toBeNull()
    expect(await getProjectAssets(p1.id)).toHaveLength(0)
    expect((await getProjectAssets(p2.id)).map((a) => a.id)).toEqual(['b1'])
  })
})

describe('preferências da máquina (kv)', () => {
  it('lembra o último evento e a saída de áudio', async () => {
    await setKv('lastProjectId', 'abc')
    await setKv('outputDeviceId', 'usb-123')
    expect(await getKv('lastProjectId')).toBe('abc')
    expect(await getKv('outputDeviceId')).toBe('usb-123')
  })

  it('lembra o fone e o volume da prévia (ausentes = mesmas caixas, 100%)', async () => {
    expect(await getKv('previewDeviceId')).toBeUndefined()
    expect(await getKv('previewVolume')).toBeUndefined()
    await setKv('previewDeviceId', 'fone-1')
    await setKv('previewVolume', 0.3)
    expect(await getKv('previewDeviceId')).toBe('fone-1')
    expect(await getKv('previewVolume')).toBe(0.3)
  })
})
