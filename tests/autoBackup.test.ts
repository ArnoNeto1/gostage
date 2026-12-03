import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { autoCopyFileName } from '../src/backup/autoCopyFiles'
import { MANIFEST_PATH } from '../src/backup/format'
import { createCue, createProject } from '../src/domain/defaults'
import type { Project } from '../src/domain/types'
import { putAsset } from '../src/persistence/assetRepo'
import { flushAutosave, startAutosave, stopAutosave } from '../src/persistence/autosave'
import { DB_NAME, closeDb, getKv } from '../src/persistence/db'
import { saveProject } from '../src/persistence/projectRepo'
import {
  backupNow,
  chooseBackupFolder,
  disableAutoBackup,
  reauthorizeBackupFolder,
  recordBackup,
  startAutoBackup,
  useAutoBackup,
  type AutoBackupOptions,
} from '../src/services/autoBackup'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'
import { FakeFolder } from './fakeFolder'
import { cfg } from './fakeInputAudio'

const engine = AudioEngine.get()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let active = 0
/** Som tocando (faixa, efeito ou prévia): o motor conta e o espelho dele avisa a interface. */
function setActive(count: number): void {
  active = count
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, activeCount: count } })
}

/** Microfone da mesa ligado: aberto (sem o Cortar) também é som ao vivo. */
function setMic(open: boolean): void {
  const channel = { ...cfg('m', 'mic'), connection: 'ok' as const, cut: !open, error: null, deviceChannels: null }
  const inputs = { channels: [channel], devices: [], labelsAvailable: true }
  vi.spyOn(engine.inputs, 'snapshot', 'get').mockReturnValue(inputs)
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, inputs } })
}

let stop: () => void = () => undefined
let folder: FakeFolder
let saved: unknown[] = []

/** Os 2 min do app viram 40 ms; o silêncio, 10 ms; a nova tentativa, 30 ms. */
function start(patch: Partial<AutoBackupOptions> = {}): void {
  stop = startAutoBackup({
    debounceMs: 40,
    quietMs: 10,
    retryMs: 30,
    loadFolder: async () => folder,
    saveFolder: async (value) => void saved.push(value),
    pickFolder: async () => folder,
    ...patch,
  })
}

async function openEvent(): Promise<Project> {
  const project = createProject('Formatura')
  project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }))
  await saveProject(project)
  await putAsset({
    id: 'a1',
    projectId: project.id,
    name: 'entrada.mp3',
    mimeType: 'audio/mpeg',
    size: 3,
    duration: 2,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }),
  })
  useProjectStore.setState({ project, assets: {} })
  return project
}

const cueNames = async (fileName: string): Promise<string[]> => {
  const zip = await JSZip.loadAsync(await folder.blob(fileName).arrayBuffer(), { checkCRC32: true })
  const manifest = JSON.parse((await zip.file(MANIFEST_PATH)?.async('string')) ?? '{}') as { project: Project }
  return manifest.project.cues.map((cue) => cue.name)
}

const copyToasts = () => useUiStore.getState().toasts.filter((toast) => toast.message.startsWith('A cópia automática'))
const storedLog = async (): Promise<Record<string, unknown>> => ((await getKv('backupLog')) ?? {}) as Record<string, unknown>

beforeEach(() => {
  setActive(0)
  vi.spyOn(engine, 'getActiveCount').mockImplementation(() => active)
  useUiStore.setState({ mode: 'edit', toasts: [], dialog: null })
  useAutoBackup.setState({ log: {}, error: null, reveal: false })
  folder = new FakeFolder()
  saved = []
  startAutosave()
})

afterEach(async () => {
  stop()
  stopAutosave()
  await sleep(30) // deixa terminar o que estava gravando (registro da cópia, autosave)
  await flushAutosave()
  vi.restoreAllMocks()
  useProjectStore.setState({ project: null, assets: {}, projects: [] })
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('cópia automática (serviço)', () => {
  it('copia sozinha depois da mudança (2 min no app), no modo edição e em silêncio, e registra no kv', async () => {
    const project = await openEvent()
    start()
    // Evento nunca copiado: entra na fila.
    const name = autoCopyFileName('Formatura', project.id, new Date())
    await vi.waitFor(() => expect(folder.names()).toEqual([name]))
    await vi.waitFor(async () =>
      expect((await storedLog())[project.id]).toMatchObject({ fileName: name, kind: 'auto', projectUpdatedAt: project.updatedAt }),
    )
    expect(useAutoBackup.getState()).toMatchObject({ access: 'granted', folderName: folder.name, error: null })

    // Mudou (renomeou): nova cópia com a mudança; a do nome antigo, do mesmo dia, sai.
    useProjectStore.getState().renameProject('Formatura 2026')
    const renamed = autoCopyFileName('Formatura 2026', project.id, new Date())
    await vi.waitFor(() => expect(folder.names()).toEqual([renamed]))
    expect(await cueNames(renamed)).toEqual(['Entrada'])
  })

  it('no ao vivo e com som tocando não copia; volta o silêncio no modo edição, copia', async () => {
    await openEvent()
    useUiStore.setState({ mode: 'live' })
    start()
    await sleep(120)
    expect(folder.names()).toEqual([])
    expect(useAutoBackup.getState().blocked).toBe('live')

    setActive(1)
    useUiStore.setState({ mode: 'edit' })
    await sleep(80)
    expect(folder.names()).toEqual([])
    expect(useAutoBackup.getState().blocked).toBe('playing')

    setActive(0)
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1))
  })

  it('microfone da mesa aberto segura a cópia como som tocando; cortado, copia', async () => {
    await openEvent()
    setMic(true)
    start()
    await sleep(80)
    expect(folder.names()).toEqual([])
    expect(useAutoBackup.getState().blocked).toBe('playing')
    setMic(false)
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1))
  })

  it('o microfone abre no meio da cópia: ela para na hora', async () => {
    await openEvent()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    folder.onWrite = () => gate
    start()
    await vi.waitFor(() => expect(useAutoBackup.getState().copying).toBe(true))
    setMic(true)
    release()
    await vi.waitFor(() => expect(useAutoBackup.getState().copying).toBe(false))
    expect(folder.aborts).toBe(1)
    expect(folder.names()).toEqual([])
  })

  it('o som começa no meio da cópia: para na hora, o arquivo anterior fica e a cópia é refeita no silêncio', async () => {
    await openEvent()
    start()
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1))
    const [name] = folder.names()
    const before = [...(folder.files.get(name) ?? [])]

    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let writes = 0
    folder.onWrite = async () => {
      writes += 1
      if (writes === 1) await gate
    }
    useProjectStore.getState().addCue({ name: 'Hino' })
    await vi.waitFor(() => expect(writes).toBe(1))
    setActive(1) // o som começou com a cópia gravando
    release()
    await vi.waitFor(() => expect(useAutoBackup.getState().copying).toBe(false))
    expect(folder.aborts).toBe(1)
    expect([...(folder.files.get(name) ?? [])]).toEqual(before)
    expect(await cueNames(name)).toEqual(['Entrada'])

    folder.onWrite = null
    setActive(0)
    await vi.waitFor(async () => expect(await cueNames(name)).toEqual(['Entrada', 'Hino']))
  })

  it('falha vira estado com um aviso só; quando volta a funcionar, o estado limpa', async () => {
    await openEvent()
    folder.failOpen = new DOMException('sem espaço', 'QuotaExceededError')
    start()
    await vi.waitFor(() => expect(useAutoBackup.getState().error).toBe('O disco da pasta está cheio.'))
    expect(copyToasts()).toHaveLength(1)
    useUiStore.setState({ toasts: [] })
    await sleep(150) // novas tentativas falham, sem aviso novo
    expect(copyToasts()).toHaveLength(0)
    expect(folder.names()).toEqual([])

    folder.failOpen = null
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1), { timeout: 3000 })
    await vi.waitFor(() => expect(useAutoBackup.getState().error).toBeNull())
  })

  it('pasta pedindo autorização (navegador reaberto): não copia nem avisa; reautorizada, copia', async () => {
    await openEvent()
    folder.permission = 'prompt'
    start()
    await vi.waitFor(() => expect(useAutoBackup.getState().access).toBe('prompt'))
    await sleep(80)
    expect(folder.names()).toEqual([])
    expect(copyToasts()).toHaveLength(0)

    await reauthorizeBackupFolder()
    expect(useAutoBackup.getState().access).toBe('granted')
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1))
  })

  it('escolher pasta: lembra e já faz a primeira cópia; desligar esquece a pasta e para de copiar', async () => {
    await openEvent()
    start({ loadFolder: async () => null })
    await sleep(20)
    expect(useAutoBackup.getState().access).toBe('none')

    await chooseBackupFolder()
    expect(saved).toEqual([folder])
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1))

    await disableAutoBackup()
    expect(saved.at(-1)).toBeNull()
    expect(useAutoBackup.getState()).toMatchObject({ access: 'none', folderName: null })
    useProjectStore.getState().renameProject('Outro nome')
    await sleep(120)
    expect(folder.names()).toHaveLength(1)
  })

  it('evento apagado sai da fila: nenhuma "cópia" marcada de algo que não existe mais', async () => {
    const project = await openEvent()
    const summary = (id: string, name: string) => ({ id, name, updatedAt: 1, cueCount: 0, padCount: 0 })
    useProjectStore.setState({ projects: [summary(project.id, project.name)] })
    start({ debounceMs: 80 })
    let runs = 0
    const off = useAutoBackup.subscribe((state, prev) => {
      if (state.copying && !prev.copying) runs += 1
    })
    await vi.waitFor(() => expect(useAutoBackup.getState().dueAt).not.toBeNull())
    // Apagado: sai da lista de eventos e fecha.
    useProjectStore.setState({ project: null, projects: [summary('outro', 'Outro')] })
    await sleep(200)
    off()
    expect(runs).toBe(0)
    expect(folder.names()).toEqual([])
    expect(useAutoBackup.getState().dueAt).toBeNull()
  })

  it('valor estranho guardado como pasta: cópia automática desligada', async () => {
    await openEvent()
    start({ loadFolder: async () => ({ kind: 'directory', name: 'C:/copias' }) })
    await sleep(60)
    expect(useAutoBackup.getState()).toMatchObject({ access: 'none', folderName: null })
  })

  it('exportação manual conta como cópia em dia; "Fazer cópia agora" copia assim mesmo, mas só no silêncio', async () => {
    const project = await openEvent()
    await recordBackup(project.id, { at: Date.now(), fileName: 'formatura.gostage.zip', projectUpdatedAt: project.updatedAt, kind: 'manual' })
    start()
    await sleep(120)
    expect(folder.names()).toEqual([])
    expect((await storedLog())[project.id]).toMatchObject({ kind: 'manual', fileName: 'formatura.gostage.zip' })

    // Pedido com som tocando: espera o silêncio (nunca copia tocando) e sai sozinho depois.
    setActive(1)
    backupNow()
    await sleep(60)
    expect(folder.names()).toEqual([])

    setActive(0)
    await vi.waitFor(() => expect(folder.names()).toHaveLength(1))
    await vi.waitFor(async () => expect((await storedLog())[project.id]).toMatchObject({ kind: 'auto' }))
  })

  it('exportação por download fica registrada, mas não conta como cópia em dia: a cópia automática copia assim mesmo', async () => {
    const project = await openEvent()
    await recordBackup(project.id, { at: Date.now(), fileName: 'formatura.gostage.zip', projectUpdatedAt: project.updatedAt, kind: 'download' })
    expect((await storedLog())[project.id]).toMatchObject({ kind: 'download', fileName: 'formatura.gostage.zip' })
    start()
    await vi.waitFor(() => expect(folder.names()).toEqual([autoCopyFileName('Formatura', project.id, new Date())]))
    await vi.waitFor(async () => expect((await storedLog())[project.id]).toMatchObject({ kind: 'auto' }))
  })
})
