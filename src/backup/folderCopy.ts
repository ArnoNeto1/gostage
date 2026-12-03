import { KEEP_DAYS, autoCopyFileName, copiesToRemove } from './autoCopyFiles'
import type { BackupRecord } from './autoCopyRules'
import { prepareBackup } from './exportZip'
import { writeToWritable, type WritableLike } from './zipWriter'

// Grava a cópia automática numa pasta escolhida pelo operador (File System Access API: Chrome, Edge
// e o app de Windows). Testado em tests/folderCopy.test.ts com uma pasta de mentira.

export type PermissionStateLike = 'granted' | 'prompt' | 'denied'

/** O que usamos de um FileSystemDirectoryHandle (os tipos do navegador não trazem tudo). */
export interface FolderHandle {
  readonly kind: 'directory'
  readonly name: string
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<WritableLike> }>
  removeEntry(name: string): Promise<void>
  values(): AsyncIterable<{ readonly kind: 'file' | 'directory'; readonly name: string }>
  queryPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionStateLike>
  requestPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionStateLike>
}

/** Valor lido do kv: é mesmo uma pasta (handle de diretório)? Qualquer outra coisa = sem pasta. */
export function isFolderHandle(value: unknown): value is FolderHandle {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    v.kind === 'directory' &&
    typeof v.name === 'string' &&
    typeof v.getFileHandle === 'function' &&
    typeof v.removeEntry === 'function' &&
    typeof v.values === 'function'
  )
}

/** Permissão de gravação na pasta agora (sem perguntar nada ao operador). */
export async function folderAccess(folder: FolderHandle): Promise<PermissionStateLike> {
  if (typeof folder.queryPermission !== 'function') return 'granted'
  try {
    return await folder.queryPermission({ mode: 'readwrite' })
  } catch {
    return 'prompt'
  }
}

export interface FolderCopyOptions {
  /** Interrompe a cópia (o som começou, o ao vivo entrou): o arquivo anterior fica intacto. */
  signal?: AbortSignal
  /** Fração gravada (0–1). */
  onProgress?: (fraction: number) => void
  now?: Date
  keepDays?: number
}

export interface FolderCopyResult {
  record: BackupRecord
  /** Cópias antigas apagadas pela retenção. */
  removed: string[]
}

/**
 * Grava a cópia do evento na pasta: um arquivo por evento por dia, sobrescrito ao longo do dia
 * (o Chrome grava num temporário e troca no fechamento: o arquivo bom nunca é substituído por um
 * pela metade). Depois apaga as cópias antigas DESTE evento além dos 3 dias mais recentes; nada
 * mais da pasta é tocado. `null` = o evento não existe mais.
 */
export async function copyEventToFolder(
  folder: FolderHandle,
  projectId: string,
  options: FolderCopyOptions = {},
): Promise<FolderCopyResult | null> {
  const { signal, onProgress, now = new Date(), keepDays = KEEP_DAYS } = options
  const bundle = await prepareBackup(projectId, { signal, now })
  if (!bundle) return null
  signal?.throwIfAborted()
  const fileName = autoCopyFileName(bundle.project.name, bundle.project.id, now)
  const { file, created } = await openCopyFile(folder, fileName)
  try {
    await writeToWritable(await file.createWritable(), bundle.parts, {
      signal,
      onProgress: (written, total) => onProgress?.(total > 0 ? written / total : 1),
    })
  } catch (err) {
    // Primeira cópia do dia que não terminou: o navegador já criou o arquivo (vazio). Não deixa um
    // .zip vazio com cara de cópia na pasta (ele ainda contaria como um dia na retenção).
    if (created) await folder.removeEntry(fileName).catch(() => undefined)
    throw err
  }
  const record: BackupRecord = { at: Date.now(), fileName, projectUpdatedAt: bundle.project.updatedAt, kind: 'auto' }
  return { record, removed: await pruneOldCopies(folder, bundle.project.id, fileName, keepDays) }
}

const isNotFound = (err: unknown): boolean => (err as { name?: unknown } | null)?.name === 'NotFoundError'

/** Abre o arquivo do dia; `created` = não existia (o navegador cria vazio na hora). */
async function openCopyFile(
  folder: FolderHandle,
  fileName: string,
): Promise<{ file: { createWritable(): Promise<WritableLike> }; created: boolean }> {
  try {
    return { file: await folder.getFileHandle(fileName), created: false }
  } catch (err) {
    if (!isNotFound(err)) throw err
    return { file: await folder.getFileHandle(fileName, { create: true }), created: true }
  }
}

/** Retenção: falha ao apagar uma cópia antiga não estraga a cópia nova (fica para a próxima vez). */
async function pruneOldCopies(folder: FolderHandle, projectId: string, keptName: string, keepDays: number): Promise<string[]> {
  const names: string[] = []
  try {
    for await (const entry of folder.values()) if (entry.kind === 'file') names.push(entry.name)
  } catch (err) {
    console.warn('[StageCue] não deu para listar a pasta das cópias', err)
    return []
  }
  const removed: string[] = []
  for (const name of copiesToRemove(names, projectId, keptName, keepDays)) {
    try {
      await folder.removeEntry(name)
      removed.push(name)
    } catch (err) {
      console.warn(`[StageCue] não deu para apagar a cópia antiga "${name}"`, err)
    }
  }
  return removed
}
