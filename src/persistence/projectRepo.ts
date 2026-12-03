import type { AssetRecord, Project, ProjectSummary } from '../domain/types'
import { sanitizeProject } from '../domain/validation'
import { getDb } from './db'

export async function listProjects(): Promise<ProjectSummary[]> {
  const db = await getDb()
  const all = await db.getAll('projects')
  return all
    .map((p) => ({
      id: p.id,
      name: p.name,
      updatedAt: p.updatedAt,
      cueCount: Array.isArray(p.cues) ? p.cues.length : 0,
      padCount: Array.isArray(p.pads) ? p.pads.length : 0,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Lê e valida um projeto. `null` se não existir ou estiver ilegível. */
export async function getProject(id: string): Promise<Project | null> {
  const db = await getDb()
  const raw: unknown = await db.get('projects', id)
  return raw === undefined ? null : sanitizeProject(raw)
}

export async function saveProject(project: Project): Promise<void> {
  const db = await getDb()
  await db.put('projects', project)
}

/** Grava um evento novo junto com os áudios dele numa transação só: entra tudo ou nada. */
export async function saveProjectWithAssets(project: Project, assets: readonly AssetRecord[]): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['projects', 'assets'], 'readwrite')
  const assetStore = tx.objectStore('assets')
  const writes: Promise<unknown>[] = assets.map((record) => assetStore.put(record))
  writes.push(tx.objectStore('projects').put(project), tx.done)
  await Promise.all(writes)
}

/** Apaga o projeto e todos os seus áudios numa única transação. */
export async function deleteProject(id: string): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['projects', 'assets'], 'readwrite')
  await tx.objectStore('projects').delete(id)
  let cursor = await tx.objectStore('assets').index('by-project').openCursor(id)
  while (cursor) {
    await cursor.delete()
    cursor = await cursor.continue()
  }
  await tx.done
}
