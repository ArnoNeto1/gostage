import { deleteDB } from 'idb'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { exportProjectZip } from '../src/backup/exportZip'
import { BACKUP_VERSION, MANIFEST_PATH, buildManifest, parseManifest, referencedAssetIds, remapForImport } from '../src/backup/format'
import { importProjectZip } from '../src/backup/importZip'
import { createCue, createProject } from '../src/domain/defaults'
import { screenAssetIds } from '../src/domain/screen'
import type { AssetRecord, Project } from '../src/domain/types'
import { getProjectAssets, putAsset, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { saveProject } from '../src/persistence/projectRepo'

// Cópia de segurança com telão: as fotos vão no .zip (foto/<id>.jpg); os vídeos ficam fora (pasta midia),
// só a referência (`video.file`) vai no manifesto. Dados sintéticos.

const TOO_NEW = 'Esta cópia foi feita por uma versão mais nova do GoStage. Atualize o app para importá-la.'

afterEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
})

function asset(id: string, projectId: string, kind: 'audio' | 'photo'): AssetRecord {
  const mimeType = kind === 'audio' ? 'audio/mpeg' : 'image/jpeg'
  return {
    id,
    projectId,
    name: kind === 'audio' ? `${id}.mp3` : `${id}.jpg`,
    mimeType,
    size: 3,
    duration: 0,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array([7, 8, 9])], { type: mimeType }),
  }
}

/** Evento com uma música com foto presa, uma linha Foto, uma Sequência, um vídeo e a tela fixa com imagem. */
function telaoEvent(): Project {
  const project = createProject('Formatura')
  project.settings.screenImageId = 'logo'
  project.cues.push(
    createCue({ name: 'Entrada', assetId: 'a1', screen: { kind: 'photo', assetId: 'f3' } }),
    createCue({ name: 'Foto', step: { kind: 'photo', assetId: 'f1' } }),
    createCue({ name: 'Sequência de fotos', step: { kind: 'slideshow', assetIds: ['f1', 'f2'], seconds: 6 } }),
    createCue({ name: 'Vídeo', video: { file: 'abc123.mp4', duration: 20 } }),
  )
  return project
}

const PHOTOS = ['f1', 'f2', 'f3', 'logo']

describe('cópia de segurança com telão', () => {
  it('backup roundtrip keeps photos and drops videos', async () => {
    const project = telaoEvent()
    await saveProject(project)
    await putAsset(asset('a1', project.id, 'audio'))
    for (const id of PHOTOS) await putAsset(asset(id, project.id, 'photo'))

    const blob = await exportProjectZip(project.id)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const names = Object.keys(zip.files).sort()
    expect(names).toEqual([MANIFEST_PATH, 'audio/a1.mp3', ...PHOTOS.map((id) => `foto/${id}.jpg`)].sort())
    expect(names.some((n) => /\.(mp4|m4v|mov|webm)$/.test(n))).toBe(false)
    const manifest = JSON.parse((await zip.file(MANIFEST_PATH)?.async('string')) ?? '{}') as {
      version: number
      project: Project
      assets: Array<{ path: string; mimeType: string }>
    }
    expect(manifest.version).toBe(8)
    expect(manifest.project.cues[3].video).toEqual({ file: 'abc123.mp4', duration: 20 })
    expect(manifest.assets.filter((a) => a.path.startsWith('foto/')).map((a) => a.mimeType)).toEqual(PHOTOS.map(() => 'image/jpeg'))

    const result = await importProjectZip(blob)
    expect(result).toMatchObject({ audioCount: 5, missingAudio: 0 })
    const imported = result.project
    expect(imported.cues[3].video).toEqual({ file: 'abc123.mp4', duration: 20 })
    const records = await getProjectAssets(imported.id)
    const photos = records.filter((r) => r.mimeType === 'image/jpeg')
    expect(photos).toHaveLength(4)
    expect(new Set(photos.map((r) => r.id))).toEqual(new Set(screenAssetIds(imported)))
    for (const photo of photos) expect(photo.blob.type).toBe('image/jpeg')
  })

  it('manifest version is 8 with telão content and 7 without', () => {
    expect(BACKUP_VERSION).toBe(8)
    const plain = createProject('Sem telão')
    plain.lists.push({ ...plain.lists[0], id: 'l2', name: 'Outra' })
    expect(buildManifest(plain, []).version).toBe(7)
    expect(buildManifest(createProject('Nada'), []).version).toBe(3)

    const variants: Array<(p: Project) => void> = [
      (p) => p.cues.push(createCue({ video: { file: 'v.mp4', duration: 1 } })),
      (p) => p.cues.push(createCue({ step: { kind: 'photo', assetId: null } })),
      (p) => p.cues.push(createCue({ step: { kind: 'slideshow', assetIds: [], seconds: 5 } })),
      (p) => p.cues.push(createCue({ screen: { kind: 'video', video: { file: 'l.webm', duration: 2 } } })),
      (p) => {
        p.settings.screenImageId = 'logo'
      },
    ]
    for (const change of variants) {
      const project = createProject('Com telão')
      change(project)
      expect(buildManifest(project, []).version).toBe(8)
    }
  })

  it('cópia de versão 9 é recusada como versão mais nova; a 8 é lida', () => {
    const manifest = JSON.parse(JSON.stringify(buildManifest(telaoEvent(), []))) as Record<string, unknown>
    expect(parseManifest(manifest).ok).toBe(true)
    expect(parseManifest({ ...manifest, version: 9 })).toEqual({ ok: false, error: TOO_NEW })
  })

  it('foto com tipo estranho no manifesto vira image/jpeg; caminho fora de audio/ e foto/ é recusado', () => {
    const project = telaoEvent()
    const base = JSON.parse(JSON.stringify(buildManifest(project, [toAssetMeta(asset('f1', project.id, 'photo'))]))) as {
      assets: Array<Record<string, unknown>>
    }
    const entry = base.assets[0]
    expect(entry.path).toBe('foto/f1.jpg')
    const read = (changes: Record<string, unknown>) => {
      const result = parseManifest({ ...base, assets: [{ ...entry, ...changes }] })
      return result.ok ? result.manifest.assets : null
    }
    expect(read({ mimeType: 'text/html' })?.[0].mimeType).toBe('image/jpeg')
    expect(read({ mimeType: 'image/png' })?.[0].mimeType).toBe('image/png')
    expect(read({ mimeType: 'image/svg+xml' })?.[0].mimeType).toBe('image/jpeg')
    expect(read({ path: 'midia/x.mp4' })).toEqual([])
    expect(read({ path: 'foto/../x.jpg' })).toEqual([])
    // Áudio com tipo de imagem não passa: em audio/ só tipo de áudio.
    expect(read({ path: 'audio/f1.mp3', mimeType: 'image/png' })?.[0].mimeType).toBe('application/octet-stream')
  })

  it('import remaps photo ids in steps, cue.screen and screenImageId', () => {
    const project = telaoEvent()
    const metas = ['a1', ...PHOTOS].map((id) => toAssetMeta(asset(id, project.id, id === 'a1' ? 'audio' : 'photo')))
    const { assets } = buildManifest(project, metas)
    const { project: copy, assetIdMap } = remapForImport(project, assets, [], 5)
    const id = (old: string): string => assetIdMap.get(old) ?? 'x'
    for (const old of PHOTOS) expect(id(old)).not.toBe(old)
    expect(copy.settings.screenImageId).toBe(id('logo'))
    expect(copy.cues[0]).toMatchObject({ assetId: id('a1'), screen: { kind: 'photo', assetId: id('f3') } })
    expect(copy.cues[1].step).toEqual({ kind: 'photo', assetId: id('f1') })
    expect(copy.cues[2].step).toEqual({ kind: 'slideshow', assetIds: [id('f1'), id('f2')], seconds: 6 })
    expect(copy.cues[3]).toMatchObject({ assetId: null, video: { file: 'abc123.mp4', duration: 20 } })
    expect(new Set(referencedAssetIds(copy))).toEqual(new Set([id('a1'), ...PHOTOS.map(id)]))
  })
})
