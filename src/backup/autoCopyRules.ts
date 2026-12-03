import { BackupError } from './format'

// Regras puras da cópia de segurança automática (testadas em tests/autoCopyRules.test.ts):
// registro da última cópia (validado ao ler do kv), quando copiar e as mensagens de erro.

export const AUTO_COPY = {
  /** A cópia sai uns 2 minutos depois da última mudança no evento. */
  debounceMs: 2 * 60_000,
  /** Silêncio (e modo edição) firme antes de começar: não copia entre uma faixa e outra do ensaio. */
  quietMs: 15_000,
  /** Primeira nova tentativa depois de uma falha; dobra a cada falha seguida, até `maxRetryMs`. */
  retryMs: 60_000,
  maxRetryMs: 15 * 60_000,
} as const

export type BackupKind = 'auto' | 'manual' | 'download'

const isBackupKind = (v: unknown): v is BackupKind => v === 'auto' || v === 'manual' || v === 'download'

/** Registro da última cópia de um evento (kv `backupLog`). */
export interface BackupRecord {
  /** Quando a cópia terminou (ms). */
  at: number
  fileName: string
  /** `updatedAt` do evento que foi copiado: mudança depois disso = cópia desatualizada. */
  projectUpdatedAt: number
  /**
   * 'auto': na pasta da cópia automática ("Fazer cópia agora" incluído); 'manual': Exportar com o
   * seletor de arquivo (a gravação é confirmada); 'download': Exportar por download comum — nada
   * confirma que o arquivo foi salvo, então não conta como cópia em dia.
   */
  kind: BackupKind
}

/** Última cópia de cada evento, por id do evento. */
export type BackupLog = Readonly<Record<string, BackupRecord>>

/** Eventos guardados no registro (os de cópia mais recente ficam). */
const MAX_LOG_EVENTS = 200

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** Registro lido do kv: tudo conferido; dado estranho = sem registro (o evento conta como "nunca copiado"). */
export function sanitizeBackupRecord(raw: unknown): BackupRecord | null {
  if (!isObj(raw)) return null
  const { at, fileName, projectUpdatedAt, kind } = raw
  if (!isTime(at) || at === 0 || !isTime(projectUpdatedAt)) return null
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 255 || /[/\\]/.test(fileName)) return null
  if (!isBackupKind(kind)) return null
  return { at, fileName, projectUpdatedAt, kind }
}

/** Registro inteiro lido do kv: entradas inválidas caem fora; no máximo 200 eventos (os mais recentes). */
export function sanitizeBackupLog(raw: unknown): BackupLog {
  if (!isObj(raw)) return {}
  const entries: [string, BackupRecord][] = []
  for (const [id, value] of Object.entries(raw)) {
    if (!id || id.length > 100) continue
    const record = sanitizeBackupRecord(value)
    if (record) entries.push([id, record])
  }
  entries.sort((a, b) => b[1].at - a[1].at)
  return Object.fromEntries(entries.slice(0, MAX_LOG_EVENTS))
}

/**
 * Registro com a cópia nova (e o limite de eventos aplicado). Um download não toma o lugar de uma
 * cópia confirmada (pasta ou seletor) que já tem esta versão do evento: ela continua valendo.
 */
export function withRecord(log: BackupLog, projectId: string, record: BackupRecord): BackupLog {
  const current = log[projectId]
  if (
    record.kind === 'download' &&
    current &&
    current.kind !== 'download' &&
    current.projectUpdatedAt >= record.projectUpdatedAt
  ) {
    return log
  }
  return sanitizeBackupLog({ ...log, [projectId]: record })
}

/**
 * Falta uma cópia em dia? Sim se o evento nunca teve cópia, se mudou depois da última ou se a última
 * foi só um download (sem confirmação de que o arquivo foi salvo: a cópia automática copia assim mesmo).
 */
export function isStale(record: BackupRecord | undefined | null, updatedAt: number): boolean {
  return !record || record.kind === 'download' || record.projectUpdatedAt < updatedAt
}

/** Evento com mudança esperando cópia. */
export interface PendingCopy {
  projectId: string
  /** Hora da última mudança (ms). */
  changedAt: number
  /** `updatedAt` mais recente conhecido do evento. */
  updatedAt: number
}

export interface CopyCheckInput {
  now: number
  /** Pasta escolhida e autorizada. */
  folderReady: boolean
  mode: 'edit' | 'live'
  /** Faixas, efeitos e prévia tocando agora (microfone aberto conta como um). */
  activeCount: number
  /** Outra cópia em andamento. */
  copying: boolean
  /** Desde quando está tudo em silêncio e no modo edição (ms). */
  calmSince: number
  /** Depois de uma falha, a próxima tentativa só a partir daqui (ms). */
  retryAt: number
  pending: readonly PendingCopy[]
  log: BackupLog
  debounceMs?: number
  quietMs?: number
}

export type CopyDecision =
  | { action: 'copy'; projectId: string }
  /** Ainda não: mudança recente, silêncio recente ou nova tentativa marcada. */
  | { action: 'later'; at: number; projectId: string }
  /** Esperando o som parar, o modo edição voltar ou a outra cópia terminar. */
  | { action: 'blocked'; reason: 'live' | 'playing' | 'copying' }
  /** Nada a copiar (ou a pasta não está pronta). */
  | { action: 'none' }

/**
 * Quando copiar. Só com a pasta autorizada, no modo edição, com NADA tocando (prévia incluída), sem
 * outra cópia em andamento e com o evento mudado desde a última cópia; e só depois de 2 min da
 * última mudança e de 15 s de calma. Nunca no ao vivo.
 */
export function decideCopy(input: CopyCheckInput): CopyDecision {
  const stale = input.pending.filter((item) => isStale(input.log[item.projectId], item.updatedAt))
  if (!input.folderReady || stale.length === 0) return { action: 'none' }
  if (input.copying) return { action: 'blocked', reason: 'copying' }
  if (input.mode !== 'edit') return { action: 'blocked', reason: 'live' }
  if (input.activeCount > 0) return { action: 'blocked', reason: 'playing' }
  const debounce = input.debounceMs ?? AUTO_COPY.debounceMs
  const quiet = input.quietMs ?? AUTO_COPY.quietMs
  const next = stale.reduce((a, b) => (b.changedAt < a.changedAt ? b : a))
  const at = Math.max(next.changedAt + debounce, input.calmSince + quiet, input.retryAt)
  return at > input.now ? { action: 'later', at, projectId: next.projectId } : { action: 'copy', projectId: next.projectId }
}

/** Espera antes da próxima tentativa depois de `failures` falhas seguidas (1 min, 2, 4... até 15 min). */
export function retryDelay(failures: number, baseMs: number = AUTO_COPY.retryMs): number {
  const exponent = Math.min(10, Math.max(0, failures - 1))
  return Math.min(Math.max(baseMs, AUTO_COPY.maxRetryMs), baseMs * 2 ** exponent)
}

export type FolderAccess = 'unsupported' | 'none' | 'granted' | 'prompt' | 'denied'

export interface CopyFailure {
  /** Causa clara, para o operador. */
  message: string
  /** A falha diz algo sobre a permissão da pasta. */
  access?: 'prompt' | 'denied'
}

/** Erro da gravação → causa clara (pasta sumiu, disco cheio, sem permissão...). */
export function describeCopyError(err: unknown): CopyFailure {
  if (err instanceof BackupError) return { message: err.message }
  const name = err instanceof Error || err instanceof DOMException ? err.name : ''
  const text = err instanceof Error || err instanceof DOMException ? err.message : String(err)
  switch (name) {
    case 'NotFoundError':
      return { message: 'A pasta não foi encontrada: foi apagada, renomeada ou está num pendrive que saiu.' }
    case 'NotAllowedError':
    case 'SecurityError':
      return { message: 'Sem permissão para gravar na pasta.', access: 'prompt' }
    case 'QuotaExceededError':
      return { message: 'O disco da pasta está cheio.' }
    case 'NoModificationAllowedError':
      return { message: 'O arquivo da cópia está aberto em outro programa.' }
  }
  if (/no space|disk full|espaço/i.test(text)) return { message: 'O disco da pasta está cheio.' }
  return { message: `Não foi possível gravar a cópia (${text || 'erro desconhecido'}).` }
}

const clock = (ms: number): string => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** "hoje às 14:32", "ontem às 09:05" ou "em 02/12 às 14:32" (hora local). */
export function formatCopyTime(at: number, now: number): string {
  const day = new Date(at)
  const today = new Date(now)
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (sameDay(day, today)) return `hoje às ${clock(at)}`
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (sameDay(day, yesterday)) return `ontem às ${clock(at)}`
  const date = day.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  return `em ${date} às ${clock(at)}`
}

export interface AutoCopyViewInput {
  access: FolderAccess
  copying: boolean
  /** 0–1 */
  progress: number
  error: string | null
  blocked: 'live' | 'playing' | null
  dueAt: number | null
  /** Última cópia do evento aberto. */
  record: BackupRecord | null
  /** O evento aberto mudou depois dela. */
  stale: boolean
  now: number
}

export interface AutoCopyView {
  tone: 'ok' | 'warn' | 'bad' | 'off'
  label: string
  text: string
}

/** O que a seção "Cópia automática" mostra (um estado claro, nunca uma chuva de avisos). */
export function describeAutoCopy(input: AutoCopyViewInput): AutoCopyView {
  switch (input.access) {
    case 'unsupported':
      return {
        tone: 'off',
        label: 'Indisponível',
        text: 'Este navegador não deixa escolher uma pasta. Use o Chrome ou o Edge, ou salve a cópia com "Exportar", acima.',
      }
    case 'none':
      return {
        tone: 'off',
        label: 'Desligada',
        text: 'Escolha uma pasta (outro disco, pendrive ou pasta da nuvem): o GoStage guarda ali uma cópia do evento uns 2 minutos depois de cada mudança.',
      }
    case 'prompt':
      return { tone: 'warn', label: 'Precisa reautorizar', text: 'O navegador pede para autorizar a pasta de novo. Sem isso, nada é copiado.' }
    case 'denied':
      return { tone: 'bad', label: 'Sem permissão', text: 'O navegador não deixa gravar nesta pasta. Escolha outra pasta.' }
    case 'granted':
      break
  }
  if (input.copying) return { tone: 'ok', label: 'Copiando…', text: `Copiando o evento… ${Math.floor(input.progress * 100)}%` }
  if (input.error) {
    return { tone: 'bad', label: 'Falhou', text: `A última cópia falhou. ${input.error} O GoStage tenta de novo sozinho.` }
  }
  if (input.stale) {
    if (input.blocked === 'playing') return { tone: 'warn', label: 'Ativa', text: 'Há mudanças para copiar: esperando o silêncio.' }
    if (input.blocked === 'live') return { tone: 'warn', label: 'Ativa', text: 'Há mudanças para copiar: esperando o modo edição.' }
    if (input.dueAt !== null) {
      return { tone: 'ok', label: 'Ativa', text: `Há mudanças: a próxima cópia sai por volta das ${clock(input.dueAt)}.` }
    }
    return { tone: 'ok', label: 'Ativa', text: 'Há mudanças para copiar.' }
  }
  if (!input.record) return { tone: 'ok', label: 'Ativa', text: 'Ativa.' }
  const where = input.record.kind === 'manual' ? ' (exportada)' : ''
  return { tone: 'ok', label: 'Ativa', text: `Em dia. Última cópia ${formatCopyTime(input.record.at, input.now)}${where}.` }
}

/** Problema da cópia automática para o aviso do cabeçalho; `null` = nada a avisar. */
export function autoCopyProblem(access: FolderAccess, error: string | null): string | null {
  if (access === 'prompt') return 'A pasta da cópia automática precisa ser reautorizada.'
  if (access === 'denied') return 'Sem permissão para gravar na pasta da cópia automática.'
  if (access === 'granted' && error) return `A cópia automática falhou. ${error}`
  return null
}
