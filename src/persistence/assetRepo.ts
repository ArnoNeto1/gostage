import type { AssetAnalysis, AssetMeta, AssetRecord } from '../domain/types'
import { sanitizeLoudness } from '../domain/validation'
import { sanitizeWaveform } from '../domain/waveform'
import { getDb } from './db'

/**
 * Metadados de um registro do banco. A medição de volume e a forma de onda são conferidas (registro
 * antigo não tem; dado estranho vira "não medido"/"não calculada" e a fila analisa de novo).
 */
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
    waveform: sanitizeWaveform(record.waveform),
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
 * Grava a análise (volume medido e forma de onda) junto com o áudio; o arquivo em si nunca muda.
 * `false` se o áudio não existe mais (apagado na limpeza, por exemplo).
 */
export async function saveAssetAnalysis(id: string, analysis: AssetAnalysis): Promise<boolean> {
  const db = await getDb()
  const tx = db.transaction('assets', 'readwrite')
  const record = await tx.store.get(id)
  if (record) await tx.store.put({ ...record, loudness: analysis.loudness, waveform: analysis.waveform })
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
