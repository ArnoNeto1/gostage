import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { connectPlayLog } from '../src/app/playLog'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createPad, createProject } from '../src/domain/defaults'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { playLogWrites, readLog } from '../src/services/playLogStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const engine = AudioEngine.get()

beforeEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
  useProjectStore.setState({ project: createProject('Teste'), revision: 0 })
})
afterEach(() => vi.restoreAllMocks())

const projectId = (): string => useProjectStore.getState().project!.id

describe('ligação do registro com o controle', () => {
  it('disparo aceito de efeito com a chave ligada entra no registro; sem chave ou recusado, não', async () => {
    const off = connectPlayLog()
    const accepted = vi.spyOn(engine, 'triggerPad').mockReturnValue('start')
    useUiStore.setState({ mode: 'live' })
    controller.triggerPad(createPad('A', 0, { id: 'p-on', name: 'Hino', assetId: 'x', ecad: true, songTitle: 'Hino Nacional', songAuthors: 'Duque' }))
    controller.triggerPad(createPad('A', 1, { id: 'p-off', name: 'Sino', assetId: 'y', ecad: false }))
    accepted.mockReturnValue(false)
    controller.triggerPad(createPad('A', 2, { id: 'p-no', name: 'Recusado', assetId: 'z', ecad: true }))
    await playLogWrites()
    const log = await readLog(projectId())
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ kind: 'pad', refId: 'p-on', title: 'Hino Nacional', authors: 'Duque', live: true })
    off()
    useUiStore.setState({ mode: 'edit' })
  })

  it('efeito liga/desliga: a tecla que desliga não vira linha; no modo recomeçar cada disparo conta', async () => {
    const off = connectPlayLog()
    const trig = vi.spyOn(engine, 'triggerPad')
    const toggle = createPad('A', 0, { id: 'p-tg', name: 'Valsa', assetId: 'x', ecad: true, mode: 'toggle' })
    trig.mockReturnValueOnce('start').mockReturnValueOnce('stop')
    controller.triggerPad(toggle)
    controller.triggerPad(toggle)
    const retrig = createPad('A', 1, { id: 'p-rt', name: 'Hino', assetId: 'y', ecad: true, mode: 'retrigger' })
    trig.mockReturnValueOnce('start').mockReturnValueOnce('restart')
    controller.triggerPad(retrig)
    controller.triggerPad(retrig)
    await playLogWrites()
    expect((await readLog(projectId())).map((e) => e.refId)).toEqual(['p-tg', 'p-rt', 'p-rt'])
    off()
  })

  it('desligado, o disparo segue e nada é registrado', async () => {
    vi.spyOn(engine, 'triggerPad').mockReturnValue('start')
    controller.triggerPad(createPad('A', 0, { id: 'p-on', name: 'Hino', assetId: 'x', ecad: true }))
    await playLogWrites()
    expect(await readLog(projectId())).toEqual([])
  })
})
