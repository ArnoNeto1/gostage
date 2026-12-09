import { SCHEMA_VERSION } from '../domain/defaults'
import type { AssetLoudness, AssetMeta, Project } from '../domain/types'
import { fileExtension, guessAudioMime, sanitizeLoudness, sanitizeProject } from '../domain/validation'
import { remapScreenAssets, screenAssetIds, usesScreen } from '../domain/screen'
import { isStep } from '../domain/steps'
import { newId } from '../lib/ids'

// Formato do backup .gostage.zip (funções puras, testadas em tests/backup.test.ts e tests/backupVersion.test.ts):
//   stagecue.json        manifesto: evento (roteiro, pads, ajustes) + lista de áudios (com o volume medido)
//   audio/<id><ext>      cada arquivo de áudio, do jeito que foi importado
//   foto/<id>.jpg        cada foto do telão (linha Foto, Sequência, imagem presa, tela fixa)
// Os vídeos do telão ficam fora: só o nome do arquivo da pasta `midia` vai no evento.
// Até a 0.4.0 o app se chamava StageCue e o arquivo terminava em .stagecue.zip. O conteúdo é o mesmo:
// a importação lê qualquer .zip pelo conteúdo e aceita as cópias antigas.

/** Interno, não muda com o nome do app: identifica o formato (cópias antigas e novas, e a 0.4.0 lendo as novas). */
export const BACKUP_FORMAT = 'stagecue-backup'
/**
 * Versão do manifesto. 2 (v0.3.0): os efeitos ganharam corte (Começo/Fim). 3 (v0.4.0): equalizador
 * nas faixas e no Geral. 4: roteiro em sequência ligado; só grava 4 quem tem a chave ligada,
 * as demais cópias continuam 3 e abrem na 0.7.x. 5: alguma faixa repete um trecho (vamp); só grava 5
 * quem usa, com ou sem a sequência. 6: o roteiro tem algum passo programado (Volume, Esperar, Tocar juntas);
 * só grava 6 quem usa, com ou sem vamp e sequência. 7: o evento tem mais de uma lista ou alguma lista recomeça
 * do início (loop); só grava 7 quem usa. 8: o evento usa o telão (vídeo, foto, sequência, imagem presa ou tela fixa
 * com imagem); só grava 8 quem usa. Uma versão do app recusa cópia com versão maior que a dela ("versão mais
 * nova"): com 2, a v0.3.0 importaria esta cópia calada e perderia o equalizador.
 */
export const BACKUP_VERSION = 8
/**
 * A versão mais antiga que esta lê (1 = v0.2.0: efeitos sem corte, que tocam inteiros). Cópia 1 ou 2
 * não tem equalizador: as faixas e o Geral abrem em 0 dB, o som como estava.
 */
const OLDEST_BACKUP_VERSION = 1
/** Final do nome das cópias gravadas (exportação e cópia automática). Até a 0.4.0: '.stagecue.zip'. */
export const BACKUP_EXTENSION = '.gostage.zip'
/** Interno, não muda com o nome do app: o índice dentro do zip, nas cópias antigas e novas. */
export const MANIFEST_PATH = 'stagecue.json'
/** Teto do arquivo de backup: ao importar, o .zip é lido inteiro na memória (JSZip). Sem ZIP64. */
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024 * 1024
const MAX_ASSETS = 2000

/** Falha de backup com mensagem pronta para o operador. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

export interface BackupAssetEntry {
  id: string
  name: string
  mimeType: string
  size: number
  duration: number
  /** Volume medido (importar a cópia não mede de novo); `null` = não medido. */
  loudness: AssetLoudness | null
  /** Caminho do arquivo dentro do zip. */
  path: string
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT
  version: number
  /** Interno, parte do formato (como `format`): continua 'StageCue' nas cópias do GoStage. */
  app: 'StageCue'
  exportedAt: string
  project: Project
  assets: BackupAssetEntry[]
}

export type ManifestResult = { ok: true; manifest: BackupManifest } | { ok: false; error: string }

/** Áudios e fotos que o evento usa de fato (cues, pads e telão). */
export function referencedAssetIds(project: Project): Set<string> {
  const ids = new Set<string>(screenAssetIds(project))
  for (const cue of project.cues) if (cue.assetId) ids.add(cue.assetId)
  for (const pad of project.pads) if (pad.assetId) ids.add(pad.assetId)
  return ids
}

/** Caminho no zip: as fotos (sempre JPEG ao importar) em foto/, os áudios em audio/. */
export function assetPath(asset: { id: string; name: string; mimeType?: string }): string {
  if (asset.mimeType?.startsWith('image/')) return `foto/${asset.id}.jpg`
  return `audio/${asset.id}${fileExtension(asset.name) || '.bin'}`
}

/** A versão mínima que entende o evento: 8 com telão, 7 com mais de uma lista ou com recomeçar, 6 com passos, 5 com trecho repetido, 4 com a sequência ligada, senão 3. */
function manifestVersion(project: Project): number {
  if (usesScreen(project)) return 8
  if (project.lists.length > 1 || project.lists.some((list) => list.loop)) return 7
  if (project.cues.some(isStep)) return 6
  if (project.cues.some((cue) => cue.vamp === true)) return 5
  return project.settings.sequenceFollow === true ? 4 : 3
}

/**
 * Manifesto do backup. Os campos de cada áudio são copiados um a um, de propósito: a forma de onda
 * (até ~24 KB por áudio) fica de fora e é recalculada pela fila depois de importar.
 */
export function buildManifest(project: Project, assets: readonly AssetMeta[], now: Date = new Date()): BackupManifest {
  return {
    format: BACKUP_FORMAT,
    version: manifestVersion(project),
    app: 'StageCue',
    exportedAt: now.toISOString(),
    project,
    assets: assets.map((a) => ({
      id: a.id,
      name: a.name,
      mimeType: a.mimeType,
      size: a.size,
      duration: a.duration,
      loudness: a.loudness,
      path: assetPath(a),
    })),
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const positiveOrZero = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/** Só aceita tipo de áudio: ele vira o tipo do Blob entregue ao <audio> (nada de text/html vindo de fora). */
function audioMime(raw: unknown, name: string): string {
  return typeof raw === 'string' && /^audio\/[a-z0-9.+-]{1,60}$/i.test(raw) ? raw : guessAudioMime(name)
}

/** Foto: só JPEG, PNG ou WebP (vira o tipo do Blob mostrado no telão); outro tipo = JPEG. */
function photoMime(raw: unknown): string {
  return typeof raw === 'string' && /^image\/(jpeg|png|webp)$/i.test(raw) ? raw.toLowerCase() : 'image/jpeg'
}

function sanitizeEntry(raw: unknown): BackupAssetEntry | null {
  if (!isObj(raw)) return null
  const { id, name, path } = raw
  if (typeof id !== 'string' || !id || id.length > 100) return null
  if (typeof name !== 'string' || !name.trim()) return null
  // Só arquivos soltos dentro de audio/ ou foto/ (sem subpastas e sem "..").
  if (typeof path !== 'string' || !/^(audio|foto)\/[^/\\]{1,200}$/.test(path) || path.includes('..')) return null
  const cleanName = name.trim().slice(0, 255)
  return {
    id,
    name: cleanName,
    mimeType: path.startsWith('foto/') ? photoMime(raw.mimeType) : audioMime(raw.mimeType, cleanName),
    size: positiveOrZero(raw.size),
    duration: positiveOrZero(raw.duration),
    // Cópia antiga (sem o campo) ou valor estranho: o áudio é medido de novo depois de importado.
    loudness: sanitizeLoudness(raw.loudness),
    path,
  }
}

const NOT_A_BACKUP = 'Este arquivo não é uma cópia de segurança do GoStage.'
const TOO_NEW = 'Esta cópia foi feita por uma versão mais nova do GoStage. Atualize o app para importá-la.'

/** Valida o manifesto lido do zip. Mensagens de erro já prontas para o operador. */
export function parseManifest(raw: unknown): ManifestResult {
  if (!isObj(raw) || raw.format !== BACKUP_FORMAT) return { ok: false, error: NOT_A_BACKUP }
  const version = raw.version
  if (typeof version !== 'number' || !Number.isFinite(version)) return { ok: false, error: NOT_A_BACKUP }
  if (version > BACKUP_VERSION) return { ok: false, error: TOO_NEW }
  // Só as versões que existem (de 1 até a BACKUP_VERSION): 0, negativa ou quebrada não é cópia do app.
  if (!Number.isInteger(version) || version < OLDEST_BACKUP_VERSION) return { ok: false, error: NOT_A_BACKUP }

  const rawProject = raw.project
  if (isObj(rawProject) && typeof rawProject.schemaVersion === 'number' && rawProject.schemaVersion > SCHEMA_VERSION) {
    return { ok: false, error: TOO_NEW }
  }
  const project = sanitizeProject(rawProject)
  if (!project) return { ok: false, error: 'O evento dentro da cópia está danificado.' }

  const list = Array.isArray(raw.assets) ? raw.assets : []
  if (list.length > MAX_ASSETS) return { ok: false, error: 'A cópia tem áudios demais para um evento.' }
  const seen = new Set<string>()
  const assets: BackupAssetEntry[] = []
  for (const item of list) {
    const entry = sanitizeEntry(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    assets.push(entry)
  }

  return {
    ok: true,
    manifest: {
      format: BACKUP_FORMAT,
      version,
      app: 'StageCue',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '',
      project,
      assets,
    },
  }
}

/** "Formatura" já existe? Vira "Formatura (2)", "Formatura (3)"... */
export function uniqueName(name: string, existing: readonly string[]): string {
  if (!existing.includes(name)) return name
  for (let i = 2; ; i++) {
    const candidate = `${name} (${i})`
    if (!existing.includes(candidate)) return candidate
  }
}

/**
 * Linhas do roteiro com ids novos. O alvo de um Volume segue o id novo da música; alvo sem par
 * (música apagada) fica com o id antigo: continua "música apagada" e nunca vira `null` ("todas").
 */
function remapCues(
  cues: Project['cues'],
  mapAsset: (id: string | null) => string | null,
  mapPhoto: (id: string) => string,
): Project['cues'] {
  const idMap = new Map(cues.map((c) => [c.id, newId()] as const))
  return cues.map((c) => {
    const copy = remapScreenAssets({ ...c, id: idMap.get(c.id) ?? newId(), assetId: mapAsset(c.assetId) }, mapPhoto)
    if (c.step?.kind === 'volume' && c.step.target !== null) {
      copy.step = { ...c.step, target: idMap.get(c.step.target) ?? c.step.target }
    }
    return copy
  })
}

/**
 * Prepara o evento importado com ids novos (evento, cues, pads e áudios): importar duas
 * vezes o mesmo backup cria dois eventos e nunca sobrescreve o que já existe.
 */
export function remapForImport(
  project: Project,
  assets: readonly BackupAssetEntry[],
  existingNames: readonly string[],
  now: number = Date.now(),
): { project: Project; assetIdMap: Map<string, string> } {
  const assetIdMap = new Map(assets.map((a) => [a.id, newId()] as const))
  const mapAsset = (id: string | null): string | null => (id ? (assetIdMap.get(id) ?? null) : null)
  // Foto sem par na cópia fica com o id antigo (aparece como foto faltando), como o alvo de um Volume apagado.
  const mapPhoto = (id: string): string => assetIdMap.get(id) ?? id
  return {
    project: {
      ...project,
      id: newId(),
      name: uniqueName(project.name, existingNames),
      createdAt: now,
      updatedAt: now,
      cues: remapCues(project.cues, mapAsset, mapPhoto),
      pads: project.pads.map((p) => ({ ...p, id: newId(), assetId: mapAsset(p.assetId) })),
      settings: { ...project.settings, screenImageId: mapAsset(project.settings.screenImageId) },
    },
    assetIdMap,
  }
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** "Formatura São José" → "formatura-sao-jose-2026-12-02.gostage.zip" */
export function backupFileName(projectName: string, date: Date = new Date()): string {
  const slug =
    projectName
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .toLowerCase()
      .slice(0, 60)
      .replace(/^-+|-+$/g, '') || 'evento'
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  return `${slug}-${day}${BACKUP_EXTENSION}`
}
