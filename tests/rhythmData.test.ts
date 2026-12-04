import { deleteDB } from 'idb'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_RHYTHM_BEATS, RHYTHM_VERSION, sanitizeRhythm } from '../src/domain/rhythm'
import type { AssetRecord, AssetRhythm } from '../src/domain/types'
import { deleteAssets, getAsset, getProjectAssets, putAsset, saveAssetRhythm, toAssetMeta } from '../src/persistence/assetRepo'
import { createProject } from '../src/domain/defaults'
import { DB_NAME, closeDb, getDb, getKv, setKv } from '../src/persistence/db'
import { deleteProject, saveProject } from '../src/persistence/projectRepo'

const analyzed = (over: Record<string, unknown> = {}): unknown => ({
  status: 'analyzed',
  version: RHYTHM_VERSION,
  beats: Float32Array.from([0.5, 1, 1.5, 2]),
  downbeats: Float32Array.from([0.5, 2]),
  strength: Uint8Array.from([200, 100, 120, 90]),
  ...over,
})

function asset(id: string, projectId = 'p1'): AssetRecord {
  return {
    id,
    projectId,
    name: `${id}.wav`,
    mimeType: 'audio/wav',
    size: 3,
    duration: 4,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
  }
}

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('sanitizeRhythm', () => {
  it('ritmo válido passa igual', () => {
    const raw = analyzed()
    expect(sanitizeRhythm(raw)).toEqual(raw)
    expect(sanitizeRhythm({ status: 'skipped', version: RHYTHM_VERSION })).toEqual({ status: 'skipped', version: RHYTHM_VERSION })
    expect(sanitizeRhythm({ status: 'failed', version: RHYTHM_VERSION })).toEqual({ status: 'failed', version: RHYTHM_VERSION })
    expect(sanitizeRhythm(analyzed({ beats: new Float32Array(0), downbeats: new Float32Array(0), strength: new Uint8Array(0) }))).not.toBeNull()
  })

  it('ausente, versão diferente ou status desconhecido → null', () => {
    expect(sanitizeRhythm(undefined)).toBeNull()
    expect(sanitizeRhythm(null)).toBeNull()
    expect(sanitizeRhythm('ritmo')).toBeNull()
    expect(sanitizeRhythm(analyzed({ version: RHYTHM_VERSION + 1 }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ version: undefined }))).toBeNull()
    expect(sanitizeRhythm({ status: 'skipped', version: 0 })).toBeNull()
    expect(sanitizeRhythm({ status: 'talvez', version: RHYTHM_VERSION })).toBeNull()
  })

  it('arrays que não são do tipo certo → null', () => {
    expect(sanitizeRhythm(analyzed({ beats: [0.5, 1, 1.5, 2] }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ beats: new Float64Array([0.5, 1, 1.5, 2]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ downbeats: [0.5, 2] }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ strength: [200, 100, 120, 90] }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ strength: new Float32Array(4) }))).toBeNull()
  })

  it('tempos não finitos, negativos ou fora de ordem → null', () => {
    expect(sanitizeRhythm(analyzed({ beats: Float32Array.from([0.5, Number.NaN, 1.5, 2]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ beats: Float32Array.from([0.5, 1, Number.POSITIVE_INFINITY, 2]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ beats: Float32Array.from([-0.5, 1, 1.5, 2]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ beats: Float32Array.from([0.5, 1.5, 1, 2]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ downbeats: Float32Array.from([2, 0.5]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ downbeats: Float32Array.from([-1, 2]) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ downbeats: Float32Array.from([0.5, Number.NaN]) }))).toBeNull()
  })

  it('mais de 12 000 batidas → null; exatamente 12 000 vale', () => {
    const times = (n: number): Float32Array => Float32Array.from({ length: n }, (_, i) => i * 0.5)
    expect(sanitizeRhythm(analyzed({ beats: times(MAX_RHYTHM_BEATS), strength: new Uint8Array(MAX_RHYTHM_BEATS) }))).not.toBeNull()
    expect(sanitizeRhythm(analyzed({ beats: times(MAX_RHYTHM_BEATS + 1), strength: new Uint8Array(MAX_RHYTHM_BEATS + 1) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ downbeats: times(MAX_RHYTHM_BEATS + 1) }))).toBeNull()
  })

  it('strength de tamanho diferente de beats → null', () => {
    expect(sanitizeRhythm(analyzed({ strength: new Uint8Array(3) }))).toBeNull()
    expect(sanitizeRhythm(analyzed({ strength: new Uint8Array(5) }))).toBeNull()
  })
})

describe('ritmo no banco', () => {
  it('grava e volta (Float32Array e Uint8Array intactos); áudio sem ritmo abre sem ele', async () => {
    await putAsset(asset('a1'))
    await putAsset(asset('a2'))
    const rhythm = analyzed() as AssetRhythm
    expect(await saveAssetRhythm('a1', rhythm)).toBe(true)
    expect((await getAsset('a1'))?.rhythm).toEqual(rhythm)
    expect((await getAsset('a2'))?.rhythm).toBeNull()
    const all = Object.fromEntries((await getProjectAssets('p1')).map((r) => [r.id, toAssetMeta(r).rhythm]))
    expect(all.a1).toEqual(rhythm)
    expect(all.a2).toBeNull()
    expect((await getAsset('a1'))?.rhythm).toMatchObject({ beats: expect.any(Float32Array), strength: expect.any(Uint8Array) })
  })

  it('putAsset não grava ritmo (nem regrava o que já existe)', async () => {
    await putAsset({ ...asset('a1'), rhythm: analyzed() as AssetRhythm })
    expect(await (await getDb()).count('rhythm')).toBe(0)
    await saveAssetRhythm('a1', { status: 'skipped', version: RHYTHM_VERSION })
    await putAsset(asset('a1'))
    expect((await getAsset('a1'))?.rhythm).toEqual({ status: 'skipped', version: RHYTHM_VERSION })
  })

  it('apagar o áudio apaga o ritmo', async () => {
    await putAsset(asset('a1'))
    await putAsset(asset('a2'))
    await saveAssetRhythm('a1', { status: 'failed', version: RHYTHM_VERSION })
    await saveAssetRhythm('a2', { status: 'failed', version: RHYTHM_VERSION })
    await deleteAssets(['a1'])
    expect(await (await getDb()).getAllKeys('rhythm')).toEqual(['a2'])
  })

  it('apagar o projeto apaga o ritmo dos áudios dele (e só dos dele)', async () => {
    const p1 = createProject('Evento 1')
    const p2 = createProject('Evento 2')
    await saveProject(p1)
    await saveProject(p2)
    await putAsset(asset('a1', p1.id))
    await putAsset(asset('b1', p2.id))
    await saveAssetRhythm('a1', analyzed() as AssetRhythm)
    await saveAssetRhythm('b1', { status: 'skipped', version: RHYTHM_VERSION })
    await deleteProject(p1.id)
    expect(await (await getDb()).getAllKeys('rhythm')).toEqual(['b1'])
  })

  it('ritmo de áudio que não existe mais não é gravado', async () => {
    expect(await saveAssetRhythm('fantasma', { status: 'skipped', version: RHYTHM_VERSION })).toBe(false)
    expect(await (await getDb()).count('rhythm')).toBe(0)
  })

  it('ritmo estranho no banco vira "não analisado"', async () => {
    await putAsset(asset('a1'))
    await (await getDb()).put('rhythm', { status: 'analyzed', version: 99 } as unknown as AssetRhythm, 'a1')
    expect((await getAsset('a1'))?.rhythm).toBeNull()
  })

  it('a chave kv rhythmPending guarda e devolve', async () => {
    await setKv('rhythmPending', { assetId: 'a1', attempts: 1 })
    expect(await getKv('rhythmPending')).toEqual({ assetId: 'a1', attempts: 1 })
  })
})
