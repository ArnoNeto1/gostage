import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { exportProjectZip } from '../src/backup/exportZip'
import { BACKUP_VERSION, MANIFEST_PATH, buildManifest, parseManifest } from '../src/backup/format'
import { importProjectZip } from '../src/backup/importZip'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import type { AssetRecord, Project } from '../src/domain/types'
import { putAsset, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { listProjects, saveProject } from '../src/persistence/projectRepo'

// Versão da cópia de segurança. A v0.3.0 grava 2 (efeitos com corte) e lê 1 e 2. A v0.2.0 recusa
// cópia com versão maior que 1: com a 2, avisa "versão mais nova" em vez de importar calada e
// perder o corte dos efeitos.

const TOO_NEW = 'Esta cópia foi feita por uma versão mais nova do StageCue. Atualize o app para importá-la.'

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

/** Evento com uma faixa e um efeito cortado (Começo 0,5 s, Fim 2,5 s). */
function event(): Project {
  const project = createProject('Formatura')
  project.cues.push(createCue({ name: 'Entrada', assetId: 'a1' }))
  project.pads.push(createPad('A', 0, { name: 'Sino', assetId: 'a2', trimIn: 0.5, trimOut: 2.5 }))
  return project
}

/** O manifesto como fica no arquivo (JSON), com a versão trocada. */
function manifestJson(project: Project, version: unknown): Record<string, unknown> {
  const metas = [audio('a1', project.id), audio('a2', project.id)].map(toAssetMeta)
  return { ...JSON.parse(JSON.stringify(buildManifest(project, metas))), version }
}

/** A cópia como a v0.2.0 gravava: versão 1 e efeitos sem os campos do corte. */
function fromV020(project: Project): Record<string, unknown> {
  const manifest = manifestJson(project, 1)
  const saved = manifest.project as { pads: Record<string, unknown>[] }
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
  it('a cópia nova sai com a versão 2', async () => {
    expect(BACKUP_VERSION).toBe(2)
    expect(buildManifest(event(), []).version).toBe(2)

    // O arquivo exportado de verdade também.
    const project = event()
    await saveProject(project)
    await putAsset(audio('a1', project.id))
    await putAsset(audio('a2', project.id))
    const zip = await JSZip.loadAsync(await (await exportProjectZip(project.id)).arrayBuffer())
    const manifest = JSON.parse((await zip.file(MANIFEST_PATH)?.async('string')) ?? '{}') as { version?: unknown }
    expect(manifest.version).toBe(2)
  })

  it('lê a versão 2 com o corte dos efeitos', async () => {
    const parsed = parseManifest(manifestJson(event(), 2))
    expect(parsed.ok).toBe(true)

    const result = await importProjectZip(await zipOf(manifestJson(event(), 2)))
    expect(result.project.pads[0]).toMatchObject({ name: 'Sino', trimIn: 0.5, trimOut: 2.5 })
    expect(result).toMatchObject({ audioCount: 2, missingAudio: 0 })
  })

  it('lê a versão 1 (v0.2.0): o efeito sem corte toca inteiro', async () => {
    expect(parseManifest(fromV020(event())).ok).toBe(true)

    const result = await importProjectZip(await zipOf(fromV020(event())))
    expect(result.project.pads[0]).toMatchObject({ name: 'Sino', trimIn: 0, trimOut: null })
    expect(result.project.cues.map((cue) => cue.name)).toEqual(['Entrada'])
    expect(result).toMatchObject({ audioCount: 2, missingAudio: 0 })
  })

  it('recusa a versão 3 com a mensagem de versão mais nova, sem gravar nada', async () => {
    expect(parseManifest(manifestJson(event(), 3))).toEqual({ ok: false, error: TOO_NEW })
    await expect(importProjectZip(await zipOf(manifestJson(event(), 3)))).rejects.toThrow(TOO_NEW)
    expect(await listProjects()).toEqual([])
  })

  it('versão que nunca existiu (0, negativa, quebrada, texto) não é cópia do StageCue', () => {
    for (const version of [0, -1, 1.5, '2', null, Number.NaN]) {
      expect(parseManifest(manifestJson(event(), version)), String(version)).toEqual({
        ok: false,
        error: expect.stringContaining('não é uma cópia de segurança'),
      })
    }
  })
})
