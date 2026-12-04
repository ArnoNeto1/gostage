import type { AssetAnalysis, AssetMeta, AssetRecord, AssetRhythm } from '../domain/types'
import { sanitizeRhythm } from '../domain/rhythm'
import { sanitizeLoudness } from '../domain/validation'
import { sanitizeWaveform } from '../domain/waveform'
import { getDb, type StoredAsset } from './db'

/**
 * Metadados de um áudio. A medição de volume e a forma de onda são conferidas (áudio sem análise não
 * tem; dado estranho vira "não medido"/"não calculada" e a fila analisa de novo).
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
    rhythm: sanitizeRhythm(record.rhythm),
  }
}

/**
 * Junta o registro do áudio (store `assets`) com a análise dele (store `analysis`, a única fonte: o
 * que um registro antigo traz dentro é ignorado). Sem análise, ou com dado estranho, = "não medido".
 */
function withAnalysis(stored: StoredAsset, analysis: unknown, rhythm: unknown): AssetRecord {
  const raw = typeof analysis === 'object' && analysis !== null ? (analysis as Record<string, unknown>) : {}
  return { ...stored, loudness: sanitizeLoudness(raw.loudness), waveform: sanitizeWaveform(raw.waveform), rhythm: sanitizeRhythm(rhythm) }
}

/** Separa um áudio entre as duas stores: o registro (arquivo e metadados) e a análise, se houver. */
export function splitAsset(record: AssetRecord): { stored: StoredAsset; analysis: AssetAnalysis | null } {
  const { loudness, waveform, rhythm: _rhythm, ...stored } = record
  return { stored, analysis: loudness ? { loudness, waveform: waveform ?? null } : null }
}

/** Grava um áudio novo (importação): o registro com o arquivo e, se vier, a análise na store própria. */
export async function putAsset(record: AssetRecord): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['assets', 'analysis'], 'readwrite')
  const { stored, analysis } = splitAsset(record)
  const analysisStore = tx.objectStore('analysis')
  await Promise.all([
    tx.objectStore('assets').put(stored),
    analysis ? analysisStore.put(analysis, record.id) : analysisStore.delete(record.id),
    tx.done,
  ])
}

/** Um áudio, com a análise dele (numa transação só). */
export async function getAsset(id: string): Promise<AssetRecord | undefined> {
  const db = await getDb()
  const tx = db.transaction(['assets', 'analysis', 'rhythm'], 'readonly')
  const [stored, analysis, rhythm] = await Promise.all([
    tx.objectStore('assets').get(id),
    tx.objectStore('analysis').get(id),
    tx.objectStore('rhythm').get(id),
    tx.done,
  ])
  return stored && withAnalysis(stored, analysis, rhythm)
}

/**
 * Grava a análise (volume medido e forma de onda) na store própria. O registro do áudio, com o
 * arquivo, não é regravado. `false` se o áudio não existe mais (apagado na limpeza, por exemplo).
 */
export async function saveAssetAnalysis(id: string, analysis: AssetAnalysis): Promise<boolean> {
  const db = await getDb()
  const tx = db.transaction(['assets', 'analysis'], 'readwrite')
  const exists = (await tx.objectStore('assets').getKey(id)) !== undefined
  if (exists) await tx.objectStore('analysis').put({ loudness: analysis.loudness, waveform: analysis.waveform }, id)
  await tx.done
  return exists
}

/**
 * Grava o ritmo do áudio na store própria (o registro com o arquivo não é regravado). `false` se o
 * áudio não existe mais (apagado na limpeza, por exemplo).
 */
export async function saveAssetRhythm(id: string, rhythm: AssetRhythm): Promise<boolean> {
  const db = await getDb()
  const tx = db.transaction(['assets', 'rhythm'], 'readwrite')
  const exists = (await tx.objectStore('assets').getKey(id)) !== undefined
  if (exists) await tx.objectStore('rhythm').put(rhythm, id)
  await tx.done
  return exists
}

/**
 * Todos os áudios de um projeto, cada um com a sua análise, numa transação só. No Chrome, os Blobs
 * vindos do IndexedDB são referências a disco: listar não carrega os bytes na RAM.
 */
export async function getProjectAssets(projectId: string): Promise<AssetRecord[]> {
  const db = await getDb()
  const tx = db.transaction(['assets', 'analysis', 'rhythm'], 'readonly')
  const analysisStore = tx.objectStore('analysis')
  const rhythmStore = tx.objectStore('rhythm')
  const stored = await tx.objectStore('assets').index('by-project').getAll(projectId)
  const [analyses, rhythms] = await Promise.all([
    Promise.all(stored.map((record) => analysisStore.get(record.id))),
    Promise.all(stored.map((record) => rhythmStore.get(record.id))),
  ])
  await tx.done
  return stored.map((record, index) => withAnalysis(record, analyses[index], rhythms[index]))
}

/** Apaga vários áudios, com a análise e o ritmo de cada um, numa transação só. */
export async function deleteAssets(ids: readonly string[]): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['assets', 'analysis', 'rhythm'], 'readwrite')
  const assets = tx.objectStore('assets')
  const analysis = tx.objectStore('analysis')
  const rhythm = tx.objectStore('rhythm')
  await Promise.all([...ids.flatMap((id) => [assets.delete(id), analysis.delete(id), rhythm.delete(id)]), tx.done])
}
