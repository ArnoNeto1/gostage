import { openDB, unwrap, type DBSchema, type IDBPDatabase } from 'idb'
import type { AssetAnalysis, AssetRecord, AssetRhythm, Project } from '../domain/types'
import { sanitizeLoudness } from '../domain/validation'
import { sanitizeWaveform } from '../domain/waveform'

/**
 * Registro de um áudio na store `assets`: o arquivo e os metadados, gravados uma vez (na importação)
 * e nunca regravados — cada `put` de um registro com Blob faz o Chrome gravar o arquivo de novo no
 * disco. A análise (volume medido e forma de onda) fica na store `analysis`. Registros gravados por
 * builds de desenvolvimento da 0.3.0 ainda trazem `loudness`/`waveform` dentro: a subida para o
 * banco v2 copia isso para a store `analysis`, e daí em diante o que ficou dentro é ignorado.
 */
export type StoredAsset = Omit<AssetRecord, 'loudness' | 'waveform' | 'rhythm'>

export interface GoStageDB extends DBSchema {
  projects: { key: string; value: Project }
  assets: { key: string; value: StoredAsset; indexes: { 'by-project': string } }
  /** Análise de cada áudio, pela id dele: a única fonte do volume medido e da forma de onda. */
  analysis: { key: string; value: AssetAnalysis }
  /** Ritmo de cada áudio (Emendar inteligente), pela id dele: calculado depois, só neste computador. */
  rhythm: { key: string; value: AssetRhythm }
  /** Preferências desta máquina (fora do projeto): último evento aberto, saída de áudio... */
  kv: { key: string; value: unknown }
}

/**
 * Interno, não muda com o nome do app (GoStage, antes StageCue): os eventos e áudios guardados ficam
 * neste banco. Outro nome abriria um banco vazio e os eventos de quem atualizou sumiriam.
 */
export const DB_NAME = 'stagecue'
/** v1: 0.2.0 (projetos, áudios e preferências). v2: a análise dos áudios numa store própria. v3: o ritmo (batidas) de cada áudio. */
export const DB_VERSION = 3

let dbPromise: Promise<IDBPDatabase<GoStageDB>> | null = null

/** Conexão única (memoizada) com o banco local. */
export function getDb(): Promise<IDBPDatabase<GoStageDB>> {
  if (dbPromise) return dbPromise
  const opening = openDB<GoStageDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        db.createObjectStore('projects', { keyPath: 'id' })
        const assets = db.createObjectStore('assets', { keyPath: 'id' })
        assets.createIndex('by-project', 'projectId')
        db.createObjectStore('kv')
      }
      if (oldVersion < 2) {
        db.createObjectStore('analysis')
        if (oldVersion >= 1) copyLegacyAnalysis(unwrap(transaction))
      }
      if (oldVersion < 3) db.createObjectStore('rhythm')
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

/** Análise gravada dentro de um registro de áudio antigo; `null` se não tem (0.2.0) ou é ilegível. */
function legacyAnalysis(raw: unknown): AssetAnalysis | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { loudness, waveform } = raw as Record<string, unknown>
  const measured = sanitizeLoudness(loudness)
  return measured ? { loudness: measured, waveform: sanitizeWaveform(waveform) } : null
}

/**
 * v1 → v2, dentro da própria atualização do banco: copia para a store `analysis` a análise que
 * builds de desenvolvimento da 0.3.0 gravavam dentro do registro do áudio. Só lê os áudios (nenhum é
 * regravado). Nada aqui pode impedir o banco de abrir: o que não der para copiar a fila de medição
 * analisa de novo depois. Eventos da 0.2.0 não têm o que copiar.
 */
function copyLegacyAnalysis(tx: IDBTransaction): void {
  const analysis = tx.objectStore('analysis')
  // Erro de um pedido não desfaz a atualização inteira (nem chega à transação).
  const ignore = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
  }
  const request = tx.objectStore('assets').openCursor()
  request.onerror = ignore
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return
    try {
      const legacy = legacyAnalysis(cursor.value)
      if (legacy) analysis.put(legacy, cursor.primaryKey).onerror = ignore
    } catch (err) {
      console.warn('[GoStage] análise antiga de um áudio não copiada (ele será analisado de novo)', err)
    }
    cursor.continue()
  }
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
 * `outputDeviceLabel` e `previewDeviceLabel`: o nome do aparelho gravado junto do id (string; ausente = sem nome),
 * para os avisos dizerem o nome mesmo com o aparelho desligado.
 * `previewDeviceId`: fone da prévia do editor (string; '' ou ausente = mesmas caixas do evento).
 * `previewVolume`: volume da prévia no fone (número 0–1; ausente = 100%).
 * `backupFolder`: pasta da cópia automática (FileSystemDirectoryHandle; ausente ou `null` = desligada).
 * `backupLog`: última cópia de cada evento, por id (validada ao ler: backup/autoCopyRules.ts).
 * `analysisPending`: análise de um áudio que começou e não terminou, `{ assetId, attempts }` (trava
 * contra queda; validada ao ler: services/loudnessQueue.ts).
 * `rhythmPending`: análise de ritmo que começou e não terminou, `{ assetId, attempts }` (trava contra
 * queda; validada ao ler pela fila de ritmo).
 * `keymap`: as teclas de atalho do operador, `{ [ação]: { code, shift, ctrl, alt } | null }` (`null` = sem
 * tecla; ausente = as teclas padrão; validada ao ler: app/keymap.ts). Vale para todos os eventos.
 * `midimap`: as ligações da controladora MIDI, `{ [ação]: { kind, number, channel } }` (validada ao ler:
 * app/midiMap.ts). Por máquina: nunca no evento nem na cópia de segurança.
 * `voiceDuck`: configuração do Abaixar com a voz por id de entrada (validada ao ler: services/voiceDuckPreferences.ts).
 * `playLog:<id do evento>`: o registro do que tocou no evento, para o relatório do ECAD (lista validada ao
 * ler: services/playLogStore.ts; some junto com o evento).
 * As chaves são internas e não mudam com o nome do app: são as preferências já guardadas.
 */
export type KvKey =
  | 'lastProjectId'
  | 'outputDeviceId'
  | 'outputDeviceLabel'
  | 'presenterRemote'
  | 'previewDeviceId'
  | 'previewDeviceLabel'
  | 'previewVolume'
  | 'backupFolder'
  | 'backupLog'
  | 'analysisPending'
  | 'rhythmPending'
  | 'inputChannels'
  | 'voiceDuck'
  | 'keymap'
  | 'midimap'
  /** Telão: monitor escolhido e se estava aberto (deste computador; nunca no evento). */
  | 'projector'
  | `playLog:${string}`

export async function getKv(key: KvKey): Promise<unknown> {
  const db = await getDb()
  return db.get('kv', key)
}

export async function setKv(key: KvKey, value: unknown): Promise<void> {
  const db = await getDb()
  await db.put('kv', value, key)
}

export async function deleteKv(key: KvKey): Promise<void> {
  const db = await getDb()
  await db.delete('kv', key)
}
