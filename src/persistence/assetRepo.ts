import type { AssetMeta, AssetRecord } from '../domain/types'
import { getDb } from './db'

export function toAssetMeta(record: AssetRecord): AssetMeta {
  return {
    id: record.id,
    projectId: record.projectId,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    duration: record.duration,
    createdAt: record.createdAt,
  }
}

export async function putAsset(record: AssetRecord): Promise<void> {
  const db = await getDb()
  await db.put('assets', record)
}

export async function getAsset(id: string): Promise<AssetRecord | undefined> {
  const db = await getDb()
  return db.get('assets', id)
}

/**
 * Todos os áudios de um projeto. No Chrome, os Blobs vindos do IndexedDB são
 * referências a disco: listar não carrega os bytes na RAM.
 */
export async function getProjectAssets(projectId: string): Promise<AssetRecord[]> {
  const db = await getDb()
  return db.getAllFromIndex('assets', 'by-project', projectId)
}

/** Apaga vários áudios numa transação só. */
export async function deleteAssets(ids: readonly string[]): Promise<void> {
  const db = await getDb()
  const tx = db.transaction('assets', 'readwrite')
  await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done])
}
