import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { exportProjectZip } from '../src/backup/exportZip'
import { BACKUP_VERSION, MANIFEST_PATH, buildManifest, parseManifest } from '../src/backup/format'
import { importProjectZip } from '../src/backup/importZip'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import { createList } from '../src/domain/lists'
import { createStepCue } from '../src/domain/steps'
import type { AssetRecord, Project } from '../src/domain/types'
import { putAsset, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { getProject, listProjects, saveProject } from '../src/persistence/projectRepo'

// Versão da cópia de segurança. A v0.4.0 grava 3 (equalizador nas faixas e no Geral) e lê 1 a 3.
// A v0.3.0 recusa cópia com versão maior que 2: com a 3, avisa "versão mais nova" em vez de importar
// calada e perder o equalizador. A v0.2.0 (que lê só a 1) faz o mesmo com a 2 e a 3.

const TOO_NEW = 'Esta cópia foi feita por uma versão mais nova do GoStage. Atualize o app para importá-la.'
const FLAT = { low: 0, mid: 0, high: 0 }

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

function audio(id: string, projectId: string): AssetRecord {
  return {
    id,
    projectId,
    name: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    size: 2,
    duration: 3,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array([1, 2])], { type: 'audio/mpeg' }),
  }
}

/** Evento com uma faixa equalizada, o Geral equalizado e um efeito cortado (Começo 0,5 s, Fim 2,5 s). */
function event(): Project {
  const project = createProject('Formatura')
  project.cues.push(createCue({ name: 'Entrada', assetId: 'a1', eq: { low: 3, mid: -1.5, high: 0 } }))
  project.pads.push(createPad('A', 0, { name: 'Sino', assetId: 'a2', trimIn: 0.5, trimOut: 2.5 }))
  project.settings.masterEq = { low: -2, mid: 0, high: 1.5 }
  return project
}

/** O manifesto como fica no arquivo (JSON), com a versão trocada. */
function manifestJson(project: Project, version: unknown): Record<string, unknown> {
  const metas = [audio('a1', project.id), audio('a2', project.id)].map(toAssetMeta)
  return { ...JSON.parse(JSON.stringify(buildManifest(project, metas))), version }
}

type SavedProject = { cues: Record<string, unknown>[]; pads: Record<string, unknown>[]; settings: Record<string, unknown> }

/** A cópia como a v0.3.0 gravava: versão 2, sem os campos do equalizador. */
function fromV030(project: Project): Record<string, unknown> {
  const manifest = manifestJson(project, 2)
  const saved = manifest.project as SavedProject
  for (const cue of saved.cues) delete cue.eq
  delete saved.settings.masterEq
  return manifest
}

/** A cópia como a v0.2.0 gravava: versão 1, sem equalizador e com efeitos sem os campos do corte. */
function fromV020(project: Project): Record<string, unknown> {
  const manifest: Record<string, unknown> = { ...fromV030(project), version: 1 }
  const saved = manifest.project as SavedProject
  for (const pad of saved.pads) {
    delete pad.trimIn
    delete pad.trimOut
  }
  return manifest
}

async function zipOf(manifest: unknown): Promise<Blob> {
  const zip = new JSZip()
  zip.file(MANIFEST_PATH, JSON.stringify(manifest))
  zip.file('audio/a1.mp3', new Uint8Array([1, 2]))
  zip.file('audio/a2.mp3', new Uint8Array([1, 2]))
  return zip.generateAsync({ type: 'blob' })
}

describe('versão da cópia de segurança', () => {
  it('a cópia nova sai com a versão 3 (sem o roteiro em sequência), levando o equalizador', async () => {
    expect(buildManifest(event(), []).version).toBe(3)

    // O arquivo exportado de verdade também.
    const project = event()
    await saveProject(project)
    await putAsset(audio('a1', project.id))
    await putAsset(audio('a2', project.id))
    const zip = await JSZip.loadAsync(await (await exportProjectZip(project.id)).arrayBuffer())
    const manifest = JSON.parse((await zip.file(MANIFEST_PATH)?.async('string')) ?? '{}') as {
      version?: unknown
      project?: SavedProject
    }
    expect(manifest.version).toBe(3)
    expect(manifest.project?.cues[0].eq).toEqual({ low: 3, mid: -1.5, high: 0 })
    expect(manifest.project?.settings.masterEq).toEqual({ low: -2, mid: 0, high: 1.5 })
  })

  it('lê a versão 3 com o equalizador das faixas e do Geral (e o guarda no banco)', async () => {
    expect(parseManifest(manifestJson(event(), 3)).ok).toBe(true)

    const result = await importProjectZip(await zipOf(manifestJson(event(), 3)))
    expect(result.project.cues[0].eq).toEqual({ low: 3, mid: -1.5, high: 0 })
    expect(result.project.settings.masterEq).toEqual({ low: -2, mid: 0, high: 1.5 })
    expect(result.project.pads[0]).toMatchObject({ name: 'Sino', trimIn: 0.5, trimOut: 2.5 })
    expect(result).toMatchObject({ audioCount: 2, missingAudio: 0 })
    const saved = await getProject(result.project.id)
    expect(saved?.cues[0].eq).toEqual({ low: 3, mid: -1.5, high: 0 })
    expect(saved?.settings.masterEq).toEqual({ low: -2, mid: 0, high: 1.5 })
  })

  it('lê a versão 2 (v0.3.0): sem equalizador, faixas e Geral abrem em 0 dB; o corte dos efeitos fica', async () => {
    expect(parseManifest(fromV030(event())).ok).toBe(true)

    const result = await importProjectZip(await zipOf(fromV030(event())))
    expect(result.project.cues[0]).toMatchObject({ name: 'Entrada', eq: FLAT })
    expect(result.project.settings.masterEq).toEqual(FLAT)
    expect(result.project.pads[0]).toMatchObject({ name: 'Sino', trimIn: 0.5, trimOut: 2.5 })
    expect(result).toMatchObject({ audioCount: 2, missingAudio: 0 })
  })

  it('lê a versão 1 (v0.2.0): o efeito sem corte toca inteiro e o equalizador fica em 0 dB', async () => {
    expect(parseManifest(fromV020(event())).ok).toBe(true)

    const result = await importProjectZip(await zipOf(fromV020(event())))
    expect(result.project.pads[0]).toMatchObject({ name: 'Sino', trimIn: 0, trimOut: null })
    expect(result.project.cues.map((cue) => cue.name)).toEqual(['Entrada'])
    expect(result.project.cues[0].eq).toEqual(FLAT)
    expect(result.project.settings.masterEq).toEqual(FLAT)
    expect(result).toMatchObject({ audioCount: 2, missingAudio: 0 })
  })

  it('cópia de evento com o roteiro em sequência sai com a versão 4; sem ele, continua 3 (abre na 0.7.x)', () => {
    expect(BACKUP_VERSION).toBe(8)
    expect(buildManifest(event(), []).version).toBe(3)
    const on = event()
    on.settings.sequenceFollow = true
    expect(buildManifest(on, []).version).toBe(4)
  })

  it('lê as versões 3 e 4 (a 4 com a chave do roteiro ligada)', async () => {
    const on = event()
    on.settings.sequenceFollow = true
    const result3 = await importProjectZip(await zipOf(manifestJson(event(), 3)))
    expect(result3.project.settings.sequenceFollow).toBe(false)
    // A cópia da 0.7.x não tem listas: a chave vem dos ajustes do evento e vai para a lista "Roteiro".
    const v4 = manifestJson(on, 4)
    delete (v4.project as Record<string, unknown>).lists
    const result4 = await importProjectZip(await zipOf(v4))
    expect(result4.project.settings.sequenceFollow).toBe(true)
    expect(result4.project.lists[0].sequenceFollow).toBe(true)
  })

  it('cópia com alguma faixa em repetir trecho sai com a versão 5, e volta igual', async () => {
    const withVamp = event()
    withVamp.cues[0] = { ...withVamp.cues[0], vamp: true, vampStart: 1, vampEnd: 2.5 }
    expect(buildManifest(withVamp, []).version).toBe(5)
    withVamp.settings.sequenceFollow = true
    expect(buildManifest(withVamp, []).version).toBe(5)
    const result = await importProjectZip(await zipOf(manifestJson(withVamp, 5)))
    expect(result.project.cues[0]).toMatchObject({ vamp: true, vampStart: 1, vampEnd: 2.5 })
  })

  it('cópia com passo grava a versão 6; sem passo, segue 3, 4 ou 5 como hoje', async () => {
    const withStep = event()
    withStep.cues.push(createCue({ name: 'Volume', ...createStepCue('volume') }))
    expect(buildManifest(withStep, []).version).toBe(6)
    // O passo manda mais que o vamp e que a sequência.
    withStep.cues[0] = { ...withStep.cues[0], vamp: true, vampStart: 1, vampEnd: 2.5 }
    withStep.settings.sequenceFollow = true
    expect(buildManifest(withStep, []).version).toBe(6)
    expect(buildManifest(event(), []).version).toBe(3)
    const result = await importProjectZip(await zipOf(manifestJson(withStep, 6)))
    expect(result.project.cues.at(-1)?.step?.kind).toBe('volume')
  })

  it('recusa a versão 9 com a mensagem de versão mais nova, sem gravar nada', async () => {
    expect(parseManifest(manifestJson(event(), 9))).toEqual({ ok: false, error: TOO_NEW })
    await expect(importProjectZip(await zipOf(manifestJson(event(), 9)))).rejects.toThrow(TOO_NEW)
    expect(await listProjects()).toEqual([])
  })

  it('versão que nunca existiu (0, negativa, quebrada, texto) não é cópia do app', () => {
    for (const version of [0, -1, 1.5, 2.5, '3', null, Number.NaN]) {
      expect(parseManifest(manifestJson(event(), version)), String(version)).toEqual({
        ok: false,
        error: expect.stringContaining('não é uma cópia de segurança'),
      })
    }
  })

  it('cópia: 2 listas ou loop → versão 7; 1 lista sem loop segue a regra de hoje; importar mantém listas e listId', async () => {
    expect(buildManifest(event(), []).version).toBe(3)
    const looped = event()
    looped.lists[0] = { ...looped.lists[0], loop: true }
    expect(buildManifest(looped, []).version).toBe(7)
    const two = event()
    const festa = createList('Festa', { sequenceFollow: true })
    two.lists.push(festa)
    two.cues.push(createCue({ name: 'Festa 1', assetId: 'a1', listId: festa.id }))
    expect(buildManifest(two, []).version).toBe(7)
    // O passo (6) perde para as listas (7).
    two.cues.push(createCue({ name: 'Volume', ...createStepCue('volume'), listId: festa.id }))
    expect(buildManifest(two, []).version).toBe(7)

    const result = await importProjectZip(await zipOf(manifestJson(two, 7)))
    expect(result.project.lists.map((list) => [list.id, list.name])).toEqual(two.lists.map((list) => [list.id, list.name]))
    expect(result.project.cues.map((cue) => cue.listId)).toEqual(two.cues.map((cue) => cue.listId))
  })
})
