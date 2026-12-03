import { deleteDB } from 'idb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import type { AssetLoudness, AssetRecord } from '../src/domain/types'
import { getProjectAssets, putAsset } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb, getDb, setKv } from '../src/persistence/db'
import { listProjects, saveProject } from '../src/persistence/projectRepo'
import { openProject, restoreLastSession } from '../src/services/projectService'
import { connectEngineToStores } from '../src/store/engineBridge'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'

function record(id: string, projectId: string, createdAt: number): AssetRecord {
  return {
    id,
    projectId,
    name: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    size: 1,
    duration: 1,
    createdAt,
    loudness: null,
    blob: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }),
  }
}

const MEASURED: AssetLoudness = { status: 'measured', lufs: -14, peak: -1 }

afterEach(async () => {
  vi.restoreAllMocks()
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('limpeza de áudios sem uso', () => {
  it('ao abrir o evento, áudio que nenhuma cue ou pad usa sai do banco (com a análise dele); recém-importado espera', async () => {
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'da-cue' }))
    project.pads.push(createPad('A', 0, { name: 'Sino', assetId: 'do-pad' }))
    await saveProject(project)
    const old = Date.now() - 10 * 60_000
    await putAsset({ ...record('da-cue', project.id, old), loudness: MEASURED })
    await putAsset(record('do-pad', project.id, old))
    await putAsset({ ...record('sobra', project.id, old), loudness: MEASURED })
    await putAsset(record('recente', project.id, Date.now()))

    expect(await openProject(project.id)).toBe(true)

    const stored = (await getProjectAssets(project.id)).map((a) => a.id).sort()
    expect(stored).toEqual(['da-cue', 'do-pad', 'recente'])
    expect(Object.keys(useProjectStore.getState().assets).sort()).toEqual(['da-cue', 'do-pad'])
    expect(await (await getDb()).getAllKeys('analysis')).toEqual(['da-cue'])
  })

  it('ao abrir o evento, cada áudio chega com a análise da store própria (sem medir de novo)', async () => {
    const waveform = { duration: 1, peak: new Uint8Array(400).fill(120), rms: new Uint8Array(400).fill(80) }
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Hino', assetId: 'hino' }), createCue({ name: 'Entrada', assetId: 'entrada' }))
    await saveProject(project)
    await putAsset({ ...record('hino', project.id, 1), loudness: MEASURED, waveform })
    await putAsset(record('entrada', project.id, 1))

    expect(await openProject(project.id)).toBe(true)

    const { assets } = useProjectStore.getState()
    expect(assets.hino).toMatchObject({ loudness: MEASURED, waveform })
    expect(assets.entrada).toMatchObject({ loudness: null, waveform: null })
  })
})

describe('abrir o app', () => {
  it('se o último evento não abre, mostra o erro em vez de criar um evento vazio por cima', async () => {
    const future = { ...createProject('Do futuro'), schemaVersion: 99 }
    const db = await getDb()
    await db.put('projects', future as never)
    await setKv('lastProjectId', future.id)

    await restoreLastSession()

    expect(useProjectStore.getState().status).toBe('error')
    expect((await listProjects()).map((p) => p.name)).toEqual(['Do futuro'])
  })

  it('sem nenhum evento salvo, cria "Meu evento"', async () => {
    await restoreLastSession()
    expect((await listProjects()).map((p) => p.name)).toEqual(['Meu evento'])
    expect(useProjectStore.getState().status).toBe('ready')
  })
})

describe('ponte motor ↔ stores', () => {
  it('pad trocado ou esvaziado solta o AudioBuffer que saiu de uso; marca de cue excluída some', () => {
    const released: string[] = []
    vi.spyOn(AudioEngine.get(), 'releasePadAudio').mockImplementation((id: string) => {
      released.push(id)
    })
    const project = createProject('X')
    project.cues.push(createCue({ id: 'c1', name: 'A' }), createCue({ id: 'c2', name: 'B' }))
    useProjectStore.setState({ project, revision: 0 })
    const stop = connectEngineToStores()
    try {
      const store = useProjectStore.getState()
      store.setPad('A', 0, { name: 'Sino', assetId: 'v1' })
      store.setPad('A', 1, { name: 'Gongo', assetId: 'g1' })
      store.setPad('A', 0, { assetId: 'v2' }) // trocou o áudio do Sino
      expect(released).toEqual(['v1'])

      const gongo = useProjectStore.getState().project?.pads.find((p) => p.slot === 1)
      store.removePad(gongo?.id ?? '') // esvaziou o Gongo
      expect(released).toEqual(['v1', 'g1'])

      usePlaybackStore.setState({ played: { c1: 1, c2: 2 } })
      store.removeCue('c1')
      expect(usePlaybackStore.getState().played).toEqual({ c2: 2 })
    } finally {
      stop()
    }
  })
})
