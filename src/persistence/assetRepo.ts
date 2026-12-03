import type { AssetLoudness, AssetMeta, AssetRecord } from '../domain/types'
import { sanitizeLoudness } from '../domain/validation'
import { getDb } from './db'

/** Metadados de um registro do banco. A medição de volume é conferida (registro antigo não tem). */
export function toAssetMeta(record: AssetRecord): AssetMeta {
  return {
    id: record.id,
    projectId: record.projectId,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    duration: record.duration,
    createdAt: record.createdAt,
    loudness: sanitizeLoudness(record.loudness),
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
 * Grava o volume medido junto com o áudio (o arquivo em si nunca muda). `false` se o áudio não
 * existe mais (apagado na limpeza, por exemplo).
 */
export async function saveAssetLoudness(id: string, loudness: AssetLoudness): Promise<boolean> {
  const db = await getDb()
  const tx = db.transaction('assets', 'readwrite')
  const record = await tx.store.get(id)
  if (record) await tx.store.put({ ...record, loudness })
  await tx.done
  return record !== undefined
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
