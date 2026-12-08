import type { AssetRecord, Project, ProjectSummary } from '../domain/types'
import { sanitizeProject } from '../domain/validation'
import { splitAsset } from './assetRepo'
import { getDb } from './db'

export async function listProjects(): Promise<ProjectSummary[]> {
  const db = await getDb()
  const all = await db.getAll('projects')
  return all
    .map((p) => ({
      id: p.id,
      name: p.name,
      updatedAt: p.updatedAt,
      // Só as músicas: os passos programados não são faixas.
      cueCount: Array.isArray(p.cues) ? p.cues.filter((c) => c?.step === undefined).length : 0,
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

/**
 * Grava um evento novo junto com os áudios dele (e a análise que vier com eles, na store própria)
 * numa transação só: entra tudo ou nada.
 */
export async function saveProjectWithAssets(project: Project, assets: readonly AssetRecord[]): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['projects', 'assets', 'analysis'], 'readwrite')
  const assetStore = tx.objectStore('assets')
  const analysisStore = tx.objectStore('analysis')
  const writes: Promise<unknown>[] = []
  for (const record of assets) {
    const { stored, analysis } = splitAsset(record)
    writes.push(assetStore.put(stored))
    if (analysis) writes.push(analysisStore.put(analysis, record.id))
  }
  writes.push(tx.objectStore('projects').put(project), tx.done)
  await Promise.all(writes)
}

/** Apaga o projeto, os seus áudios (com a análise e o ritmo de cada um) e o registro do que tocou, numa única transação. */
export async function deleteProject(id: string): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['projects', 'assets', 'analysis', 'rhythm', 'kv'], 'readwrite')
  const assets = tx.objectStore('assets')
  const analysis = tx.objectStore('analysis')
  const rhythm = tx.objectStore('rhythm')
  const assetIds = await assets.index('by-project').getAllKeys(id)
  await Promise.all([
    tx.objectStore('projects').delete(id),
    tx.objectStore('kv').delete(`playLog:${id}`),
    ...assetIds.flatMap((assetId) => [assets.delete(assetId), analysis.delete(assetId), rhythm.delete(assetId)]),
    tx.done,
  ])
}
