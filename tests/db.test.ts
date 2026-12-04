import { deleteDB, openDB } from 'idb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetLoudness, AssetRecord, AssetWaveform } from '../src/domain/types'
import { deleteAssets, getAsset, getProjectAssets, putAsset, saveAssetAnalysis, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb, deleteKv, getDb, getKv, setKv } from '../src/persistence/db'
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

const MEASURED: AssetLoudness = { status: 'measured', lufs: -12.5, peak: -0.4 }
const WAVEFORM: AssetWaveform = {
  duration: 30,
  peak: Uint8Array.from({ length: 600 }, (_, i) => i % 256),
  rms: Uint8Array.from({ length: 600 }, (_, i) => (i * 7) % 256),
}

const bytesOf = async (record: AssetRecord | undefined): Promise<number[]> =>
  record ? [...new Uint8Array(await record.blob.arrayBuffer())] : []

/** Espiona as gravações no IndexedDB: a store de cada `put` e quantos registros um cursor regravou. */
function spyOnWrites(): { puts: string[]; updates: number } {
  const writes = { puts: [] as string[], updates: 0 }
  const put = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    writes.puts.push(this.name)
    return put.apply(this, args)
  })
  const update = IDBCursor.prototype.update
  vi.spyOn(IDBCursor.prototype, 'update').mockImplementation(function (this: IDBCursor, ...args: Parameters<IDBCursor['update']>) {
    writes.updates += 1
    return update.apply(this, args)
  })
  return writes
}

const analysisKeys = async (): Promise<string[]> => (await (await getDb()).getAllKeys('analysis')).sort()

afterEach(async () => {
  vi.restoreAllMocks()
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
    expect(await bytesOf(stored)).toEqual([9, 8, 7, 6])
  })

  it('volume medido fica gravado na store da análise; áudio sem análise abre como "não medido"', async () => {
    await putAsset(asset('a1', 'p1', [4, 5, 6]))
    const stored = await getAsset('a1')
    expect(stored && toAssetMeta(stored).loudness).toBeNull()

    expect(await saveAssetAnalysis('a1', { loudness: MEASURED, waveform: null })).toBe(true)
    const updated = await getAsset('a1')
    expect(updated && toAssetMeta(updated).loudness).toEqual(MEASURED)
    expect(await bytesOf(updated)).toEqual([4, 5, 6]) // o arquivo não muda
    expect(await (await getDb()).get('analysis', 'a1')).toEqual({ loudness: MEASURED, waveform: null })
  })

  it('análise de áudio que não existe mais não é gravada', async () => {
    expect(await saveAssetAnalysis('sumiu', { loudness: { status: 'tooLong' }, waveform: null })).toBe(false)
    expect(await analysisKeys()).toEqual([])
  })

  it('forma de onda: ida e volta no banco (Uint8Array intacto); áudio sem análise abre sem ela', async () => {
    await putAsset(asset('antigo', 'p1'))
    const antigo = await getAsset('antigo')
    expect(antigo && toAssetMeta(antigo).waveform).toBeNull()

    await putAsset(asset('a1', 'p1', [4, 5, 6]))
    expect(await saveAssetAnalysis('a1', { loudness: { status: 'silent' }, waveform: WAVEFORM })).toBe(true)
    const stored = await getAsset('a1')
    const meta = stored && toAssetMeta(stored)
    expect(meta?.waveform?.peak).toBeInstanceOf(Uint8Array)
    expect(meta?.waveform).toEqual(WAVEFORM)
    expect(meta?.loudness).toEqual({ status: 'silent' })
    expect(await bytesOf(stored)).toEqual([4, 5, 6])
  })

  it('gravar a análise não regrava o registro do áudio (nenhum put na store dos áudios)', async () => {
    await putAsset(asset('a1', 'p1', [4, 5, 6]))
    const writes = spyOnWrites()
    expect(await saveAssetAnalysis('a1', { loudness: MEASURED, waveform: WAVEFORM })).toBe(true)
    expect(await saveAssetAnalysis('a1', { loudness: { status: 'silent' }, waveform: WAVEFORM })).toBe(true)
    expect(writes).toEqual({ puts: ['analysis', 'analysis'], updates: 0 })
  })

  it('o registro do áudio guarda só o arquivo e os metadados; a análise vai para a store própria', async () => {
    await putAsset({ ...asset('a1', 'p1'), loudness: MEASURED, waveform: WAVEFORM })
    const db = await getDb()
    expect(Object.keys((await db.get('assets', 'a1')) ?? {}).sort()).toEqual(
      ['blob', 'createdAt', 'duration', 'id', 'mimeType', 'name', 'projectId', 'size'],
    )
    expect(await db.get('analysis', 'a1')).toEqual({ loudness: MEASURED, waveform: WAVEFORM })
  })

  it('abrir um evento lê os áudios e a análise deles numa transação só', async () => {
    await putAsset({ ...asset('a1', 'p1'), loudness: { status: 'silent' }, waveform: WAVEFORM })
    await putAsset(asset('a2', 'p1'))
    await putAsset({ ...asset('b1', 'p2'), loudness: MEASURED })
    const scopes: string[][] = []
    const transaction = IDBDatabase.prototype.transaction
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase['transaction']>
    ) {
      const [names] = args
      scopes.push(Array.from(typeof names === 'string' ? [names] : names).sort())
      return transaction.apply(this, args)
    })

    const metas = (await getProjectAssets('p1')).map(toAssetMeta)

    expect(scopes).toEqual([['analysis', 'assets', 'rhythm']])
    expect(metas.map((m) => [m.id, m.loudness, m.waveform])).toEqual([
      ['a1', { status: 'silent' }, WAVEFORM],
      ['a2', null, null],
    ])
  })

  it('análise estranha no banco vira "não medido" (a fila analisa de novo)', async () => {
    await putAsset(asset('a1', 'p1'))
    await (await getDb()).put('analysis', { loudness: { status: 'measured', lufs: 'alto' }, waveform: 'onda' } as never, 'a1')
    const [stored] = await getProjectAssets('p1')
    expect(toAssetMeta(stored)).toMatchObject({ loudness: null, waveform: null })
  })

  it('apagar o projeto apaga os áudios dele e a análise de cada um (e só os dele)', async () => {
    const p1 = createProject('Evento 1')
    const p2 = createProject('Evento 2')
    await saveProject(p1)
    await saveProject(p2)
    await putAsset({ ...asset('a1', p1.id), loudness: MEASURED, waveform: WAVEFORM })
    await putAsset(asset('a2', p1.id))
    await saveAssetAnalysis('a2', { loudness: { status: 'silent' }, waveform: null })
    await putAsset({ ...asset('b1', p2.id), loudness: MEASURED })

    await deleteProject(p1.id)

    expect(await getProject(p1.id)).toBeNull()
    expect(await getProjectAssets(p1.id)).toHaveLength(0)
    expect((await getProjectAssets(p2.id)).map((a) => a.id)).toEqual(['b1'])
    expect(await analysisKeys()).toEqual(['b1'])
  })

  it('apagar áudios (limpeza ao abrir o evento) apaga a análise junto', async () => {
    await putAsset({ ...asset('a1', 'p1'), loudness: MEASURED })
    await putAsset({ ...asset('a2', 'p1'), loudness: MEASURED })
    await deleteAssets(['a1'])
    expect(await getAsset('a1')).toBeUndefined()
    expect(await analysisKeys()).toEqual(['a2'])
  })
})

/** Schema v1 de verdade (0.2.0 e builds de desenvolvimento da 0.3.0), com registros gravados por ele. */
async function createV1(projects: unknown[], assets: unknown[]): Promise<void> {
  const v1 = await openDB(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore('projects', { keyPath: 'id' })
      const store = db.createObjectStore('assets', { keyPath: 'id' })
      store.createIndex('by-project', 'projectId')
      db.createObjectStore('kv')
    },
  })
  const tx = v1.transaction(['projects', 'assets'], 'readwrite')
  for (const project of projects) await tx.objectStore('projects').put(project)
  for (const record of assets) await tx.objectStore('assets').put(record)
  await tx.done
  v1.close()
}

describe('banco v1 → v2 (análise numa store própria)', () => {
  it('sobe para a v2 ao abrir pelo app e aproveita a análise gravada dentro dos registros, sem regravar áudio nenhum', async () => {
    const semCampos: Partial<AssetRecord> = asset('antigo', 'p1', [5, 6]) // 0.2.0: sem volume nem forma de onda
    delete semCampos.loudness
    await createV1(
      [{ schemaVersion: 1, id: 'p1', name: 'Formatura', createdAt: 1, updatedAt: 1, cues: [], pads: [], settings: {} }],
      [
        { ...asset('dev', 'p1', [1, 2, 3]), loudness: MEASURED, waveform: WAVEFORM }, // build de desenvolvimento
        { ...asset('copia', 'p1', [4]), loudness: { status: 'tooLong' }, waveform: null }, // veio de uma cópia
        semCampos,
        { ...asset('lixo', 'p1', [7]), loudness: { status: 'measured', lufs: 'alto', peak: 0 }, waveform: 'onda' },
      ],
    )
    const writes = spyOnWrites()

    const records = await getProjectAssets('p1')

    const db = await getDb()
    expect(db.version).toBe(3)
    expect(Array.from(db.objectStoreNames).sort()).toEqual(['analysis', 'assets', 'kv', 'projects', 'rhythm'])
    expect(writes).toEqual({ puts: ['analysis', 'analysis'], updates: 0 }) // só cópias para a store nova
    expect(await analysisKeys()).toEqual(['copia', 'dev'])
    const metas = Object.fromEntries(records.map((record) => [record.id, toAssetMeta(record)]))
    expect(metas.dev).toMatchObject({ loudness: MEASURED, waveform: WAVEFORM })
    expect(metas.copia).toMatchObject({ loudness: { status: 'tooLong' }, waveform: null })
    expect(metas.antigo).toMatchObject({ loudness: null, waveform: null })
    expect(metas.lixo).toMatchObject({ loudness: null, waveform: null })
    expect(await bytesOf(records.find((r) => r.id === 'dev'))).toEqual([1, 2, 3])
    expect(await bytesOf(records.find((r) => r.id === 'antigo'))).toEqual([5, 6])
  })

  it('depois de subir, a análise vale só da store própria (o que ficou dentro do registro antigo é ignorado)', async () => {
    await createV1([], [{ ...asset('dev', 'p1'), loudness: MEASURED, waveform: WAVEFORM }])
    expect(await saveAssetAnalysis('dev', { loudness: { status: 'silent' }, waveform: null })).toBe(true)
    const stored = await getAsset('dev')
    expect(stored && toAssetMeta(stored)).toMatchObject({ loudness: { status: 'silent' }, waveform: null })
    // O registro do áudio continua o que a v1 gravou (não foi regravado): só não vale mais.
    expect((await (await getDb()).get('assets', 'dev')) as unknown).toMatchObject({ loudness: MEASURED })
  })

  it('evento da 0.2.0 (sem o ajuste "Nivelar") abre com o nivelamento desligado', async () => {
    await createV1([{ schemaVersion: 1, id: 'p1', name: 'Formatura', createdAt: 1, updatedAt: 1, cues: [], pads: [], settings: { masterVolume: 0.8 } }], [])
    expect((await getProject('p1'))?.settings).toMatchObject({ masterVolume: 0.8, levelMusic: false })
  })

  it('banco novo já nasce na v3', async () => {
    const db = await getDb()
    expect(db.version).toBe(3)
    expect(Array.from(db.objectStoreNames).sort()).toEqual(['analysis', 'assets', 'kv', 'projects', 'rhythm'])
  })
})

/** Schema v2 de verdade (0.3.0 a 0.6.0), com projeto, áudio e análise gravados por ele. */
async function createV2(): Promise<void> {
  const v2 = await openDB(DB_NAME, 2, {
    upgrade(db) {
      db.createObjectStore('projects', { keyPath: 'id' })
      const store = db.createObjectStore('assets', { keyPath: 'id' })
      store.createIndex('by-project', 'projectId')
      db.createObjectStore('kv')
      db.createObjectStore('analysis')
    },
  })
  const tx = v2.transaction(['projects', 'assets', 'analysis', 'kv'], 'readwrite')
  await tx.objectStore('projects').put({ schemaVersion: 1, id: 'p1', name: 'Formatura', createdAt: 1, updatedAt: 1, cues: [], pads: [], settings: {} })
  await tx.objectStore('assets').put(asset('a1', 'p1', [9, 8]))
  await tx.objectStore('analysis').put({ loudness: MEASURED, waveform: WAVEFORM }, 'a1')
  await tx.objectStore('kv').put('p1', 'lastProjectId')
  await tx.done
  v2.close()
}

describe('banco v2 → v3 (ritmo numa store própria)', () => {
  it('sobe para a v3 mantendo projetos, áudios, análise e preferências; o ritmo começa vazio', async () => {
    await createV2()
    const db = await getDb()
    expect(db.version).toBe(3)
    expect(Array.from(db.objectStoreNames).sort()).toEqual(['analysis', 'assets', 'kv', 'projects', 'rhythm'])
    expect((await getProject('p1'))?.name).toBe('Formatura')
    expect(await getKv('lastProjectId')).toBe('p1')
    const record = await getAsset('a1')
    expect(await bytesOf(record)).toEqual([9, 8])
    expect(record && toAssetMeta(record)).toMatchObject({ loudness: MEASURED, waveform: WAVEFORM, rhythm: null })
    expect(await db.count('rhythm')).toBe(0)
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

  it('apaga uma preferência (a trava da análise sai assim)', async () => {
    await setKv('analysisPending', { assetId: 'a1', attempts: 1 })
    await deleteKv('analysisPending')
    expect(await getKv('analysisPending')).toBeUndefined()
  })
})
