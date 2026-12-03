import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { autoCopyFileName } from '../src/backup/autoCopyFiles'
import { copyEventToFolder, folderAccess, isFolderHandle } from '../src/backup/folderCopy'
import { MANIFEST_PATH } from '../src/backup/format'
import { importProjectZip } from '../src/backup/importZip'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetRecord, Project } from '../src/domain/types'
import { getProjectAssets, putAsset } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { getProject, saveProject } from '../src/persistence/projectRepo'
import { FakeFolder } from './fakeFolder'

const day = (d: number, hour = 14): Date => new Date(2026, 11, d, hour, 0)

function record(id: string, projectId: string, data: number[]): AssetRecord {
  return {
    id,
    projectId,
    name: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    size: data.length,
    duration: 2,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array(data)], { type: 'audio/mpeg' }),
  }
}

async function savedEvent(name = 'Formatura São José'): Promise<Project> {
  const project = createProject(name)
  project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }), createCue({ name: 'Valsa', assetId: 'a2' }))
  await saveProject(project)
  await putAsset(record('a1', project.id, [1, 2, 3]))
  await putAsset(record('a2', project.id, [4, 5]))
  return project
}

const manifestOf = async (blob: Blob): Promise<{ project: Project }> => {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true })
  return JSON.parse((await zip.file(MANIFEST_PATH)?.async('string')) ?? '{}')
}

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('cópia automática na pasta', () => {
  it('grava um .zip válido com o nome do padrão; o import do app aceita e os áudios batem', async () => {
    const project = await savedEvent()
    const folder = new FakeFolder()

    const result = await copyEventToFolder(folder, project.id, { now: day(3) })

    const name = autoCopyFileName(project.name, project.id, day(3))
    expect(folder.names()).toEqual([name])
    expect(result?.record).toMatchObject({ fileName: name, projectUpdatedAt: project.updatedAt, kind: 'auto' })
    expect(folder.closes).toBe(1)

    const imported = await importProjectZip(folder.blob(name))
    expect(imported).toMatchObject({ audioCount: 2, missingAudio: 0 })
    expect(imported.project.cues.map((c) => c.name)).toEqual(['Entrada', 'Valsa'])
    const sizes = (await getProjectAssets(imported.project.id)).map((a) => a.size).sort()
    expect(sizes).toEqual([2, 3])
  })

  it('no mesmo dia, sobrescreve o arquivo do dia (com o evento atualizado)', async () => {
    const project = await savedEvent()
    const folder = new FakeFolder()
    await copyEventToFolder(folder, project.id, { now: day(3, 10) })
    await saveProject({ ...project, cues: [...project.cues, createCue({ name: 'Hino' })], updatedAt: project.updatedAt + 1 })

    const second = await copyEventToFolder(folder, project.id, { now: day(3, 18) })

    expect(folder.names()).toHaveLength(1)
    const manifest = await manifestOf(folder.blob(folder.names()[0]))
    expect(manifest.project.cues.map((c) => c.name)).toEqual(['Entrada', 'Valsa', 'Hino'])
    expect(second?.record.projectUpdatedAt).toBe(project.updatedAt + 1)
  })

  it('retenção: ficam os 3 dias mais recentes deste evento; nada mais da pasta é tocado', async () => {
    const project = await savedEvent()
    const other = createProject('Ensaio')
    const folder = new FakeFolder()
    const ours = (d: number) => autoCopyFileName(project.name, project.id, day(d))
    for (const d of [1, 4, 6, 8]) folder.put(ours(d))
    folder.put(autoCopyFileName('Ensaio', other.id, day(1))) // outro evento
    folder.put('formatura-sao-jose-2026-12-01.gostage.zip') // exportada à mão
    folder.put(`${ours(1)}.crswap`) // temporário do navegador
    folder.put('notas da formatura.txt')
    folder.folders.add(ours(2)) // pasta com nome de cópia: nunca é apagada

    const result = await copyEventToFolder(folder, project.id, { now: day(10) })

    expect(result?.removed.sort()).toEqual([ours(1), ours(4)].sort())
    expect(folder.names()).toEqual(
      [
        ours(6),
        ours(8),
        ours(10),
        autoCopyFileName('Ensaio', other.id, day(1)),
        'formatura-sao-jose-2026-12-01.gostage.zip',
        `${ours(1)}.crswap`,
        'notas da formatura.txt',
      ].sort(),
    )
    expect(folder.folders.has(ours(2))).toBe(true)
  })

  it('pasta da 0.4.0 (StageCue): grava .gostage.zip, a .stagecue.zip do dia sai e as antigas saem no tempo delas', async () => {
    const project = await savedEvent()
    const other = createProject('Ensaio')
    const folder = new FakeFolder()
    const asOld = (name: string) => name.replace(/\.gostage\.zip$/, '.stagecue.zip')
    const ours = (d: number) => autoCopyFileName(project.name, project.id, day(d))
    const old = (d: number) => asOld(ours(d))
    const otherEvent = asOld(autoCopyFileName('Ensaio', other.id, day(1)))
    for (const d of [1, 7, 8, 10]) folder.put(old(d))
    folder.put(otherEvent)
    folder.put('formatura-sao-jose-2026-12-01.stagecue.zip') // exportada à mão na 0.4.0
    folder.put(`${old(1)}.crswap`)

    const result = await copyEventToFolder(folder, project.id, { now: day(10) })

    expect(result?.record.fileName).toBe(ours(10))
    expect(result?.removed.sort()).toEqual([old(1), old(10)].sort())
    expect(folder.names()).toEqual(
      [old(7), old(8), ours(10), otherEvent, 'formatura-sao-jose-2026-12-01.stagecue.zip', `${old(1)}.crswap`].sort(),
    )
    // A cópia nova é um .zip que o app importa.
    expect(await importProjectZip(folder.blob(ours(10)))).toMatchObject({ audioCount: 2, missingAudio: 0 })
  })

  it('o som começou no meio: a gravação para, o arquivo anterior fica intacto e nada é registrado', async () => {
    const project = await savedEvent()
    const folder = new FakeFolder()
    await copyEventToFolder(folder, project.id, { now: day(3, 10) })
    const name = folder.names()[0]
    const before = [...(folder.files.get(name) ?? [])]

    await saveProject({ ...project, cues: [createCue({ name: 'Só uma' })], updatedAt: project.updatedAt + 5 })
    const controller = new AbortController()
    folder.onWrite = (_file, index) => {
      if (index === 1) controller.abort()
    }
    await expect(copyEventToFolder(folder, project.id, { now: day(3, 11), signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })

    expect(folder.aborts).toBe(1)
    expect([...(folder.files.get(name) ?? [])]).toEqual(before)
    expect((await manifestOf(folder.blob(name))).project.cues.map((c) => c.name)).toEqual(['Entrada', 'Valsa'])
  })

  it('primeira cópia do dia interrompida: não deixa um .zip vazio na pasta (nem conta como um dia na retenção)', async () => {
    const project = await savedEvent()
    const folder = new FakeFolder()
    const older = autoCopyFileName(project.name, project.id, day(1))
    folder.put(older)
    const controller = new AbortController()
    folder.onWrite = () => controller.abort()

    await expect(copyEventToFolder(folder, project.id, { now: day(3), signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })

    expect(folder.names()).toEqual([older])
  })

  it('falha ao abrir o arquivo (pasta sumiu): o erro chega para virar estado; evento apagado dá null', async () => {
    const project = await savedEvent()
    const folder = new FakeFolder()
    folder.failOpen = new DOMException('sumiu', 'NotFoundError')
    await expect(copyEventToFolder(folder, project.id, { now: day(3) })).rejects.toMatchObject({ name: 'NotFoundError' })
    folder.failOpen = null
    expect(await copyEventToFolder(folder, 'apagado', { now: day(3) })).toBeNull()
    expect(folder.names()).toEqual([])
    expect(await getProject(project.id)).not.toBeNull()
  })

  it('valor lido do kv só vale se for mesmo uma pasta; permissão lida sem perguntar', async () => {
    const folder = new FakeFolder()
    expect(isFolderHandle(folder)).toBe(true)
    for (const bad of [null, undefined, 'C:/copias', 42, {}, { kind: 'file', name: 'x' }, { kind: 'directory', name: 'x' }]) {
      expect(isFolderHandle(bad), JSON.stringify(bad)).toBe(false)
    }
    folder.permission = 'prompt'
    expect(await folderAccess(folder)).toBe('prompt')
  })
})
