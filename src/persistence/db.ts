import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { AssetRecord, Project } from '../domain/types'

export interface StageCueDB extends DBSchema {
  projects: { key: string; value: Project }
  assets: { key: string; value: AssetRecord; indexes: { 'by-project': string } }
  /** Preferências desta máquina (fora do projeto): último evento aberto, saída de áudio... */
  kv: { key: string; value: unknown }
}

export const DB_NAME = 'stagecue'
export const DB_VERSION = 1

let dbPromise: Promise<IDBPDatabase<StageCueDB>> | null = null

/** Conexão única (memoizada) com o banco local. */
export function getDb(): Promise<IDBPDatabase<StageCueDB>> {
  if (dbPromise) return dbPromise
  const opening = openDB<StageCueDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('projects', { keyPath: 'id' })
        const assets = db.createObjectStore('assets', { keyPath: 'id' })
        assets.createIndex('by-project', 'projectId')
        db.createObjectStore('kv')
      }
    },
    blocking() {
      // Outra aba precisa atualizar o schema: libera a conexão para não travá-la.
      void closeDb()
    },
    terminated() {
      dbPromise = null
    },
  })
  dbPromise = opening
  opening.catch(() => {
    if (dbPromise === opening) dbPromise = null
  })
  return opening
}

export async function closeDb(): Promise<void> {
  const pending = dbPromise
  dbPromise = null
  if (!pending) return
  try {
    ;(await pending).close()
  } catch {
    // já fechado ou falhou ao abrir — nada a fazer
  }
}

/**
 * `presenterRemote`: passador de slides ligado nesta máquina (boolean; ausente = desligado).
 * `previewDeviceId`: fone da prévia do editor (string; '' ou ausente = mesmas caixas do evento).
 * `previewVolume`: volume da prévia no fone (número 0–1; ausente = 100%).
 * `backupFolder`: pasta da cópia automática (FileSystemDirectoryHandle; ausente ou `null` = desligada).
 * `backupLog`: última cópia de cada evento, por id (validada ao ler: backup/autoCopyRules.ts).
 */
export type KvKey =
  | 'lastProjectId'
  | 'outputDeviceId'
  | 'presenterRemote'
  | 'previewDeviceId'
  | 'previewVolume'
  | 'backupFolder'
  | 'backupLog'

export async function getKv(key: KvKey): Promise<unknown> {
  const db = await getDb()
  return db.get('kv', key)
}

export async function setKv(key: KvKey, value: unknown): Promise<void> {
  const db = await getDb()
  await db.put('kv', value, key)
}
