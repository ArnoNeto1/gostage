import { describe, expect, it } from 'vitest'
import {
  AUTO_COPY,
  autoCopyProblem,
  decideCopy,
  describeAutoCopy,
  describeCopyError,
  formatCopyTime,
  isStale,
  retryDelay,
  sanitizeBackupLog,
  sanitizeBackupRecord,
  withRecord,
  type AutoCopyViewInput,
  type BackupRecord,
  type CopyCheckInput,
} from '../src/backup/autoCopyRules'
import { BackupError } from '../src/backup/format'

const MIN = 60_000
const record = (patch: Partial<BackupRecord> = {}): BackupRecord => ({
  at: 1_000_000,
  fileName: 'Formatura (3f9a1c2e) 2026-12-03.stagecue.zip',
  projectUpdatedAt: 500,
  kind: 'auto',
  ...patch,
})

describe('registro da última cópia (kv)', () => {
  it('registro bom passa inteiro; campos a mais caem fora', () => {
    expect(sanitizeBackupRecord({ ...record(), extra: 'x' })).toEqual(record())
    expect(sanitizeBackupRecord(record({ kind: 'manual' }))).toEqual(record({ kind: 'manual' }))
  })

  it('dado estranho vira "sem registro" (o evento conta como nunca copiado)', () => {
    for (const bad of [
      null,
      'texto',
      [],
      { ...record(), at: Number.NaN },
      { ...record(), at: 0 },
      { ...record(), at: -5 },
      { ...record(), projectUpdatedAt: '500' },
      { ...record(), kind: 'nuvem' },
      { ...record(), fileName: '' },
      { ...record(), fileName: '../../segredo.zip' },
      { ...record(), fileName: 'x'.repeat(256) },
      { at: 1, fileName: 'a.zip', kind: 'auto' },
    ]) {
      expect(sanitizeBackupRecord(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it('registro inteiro: entradas ruins caem fora e ficam no máximo 200 eventos (os mais recentes)', () => {
    expect(sanitizeBackupLog('lixo')).toEqual({})
    expect(sanitizeBackupLog({ a: record(), b: 'lixo', ['x'.repeat(101)]: record() })).toEqual({ a: record() })
    const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`e${i}`, record({ at: i + 1 })]))
    const log = sanitizeBackupLog(many)
    expect(Object.keys(log)).toHaveLength(200)
    expect(log.e249).toBeDefined()
    expect(log.e0).toBeUndefined()
    expect(withRecord({ a: record() }, 'b', record({ at: 2 }))).toEqual({ a: record(), b: record({ at: 2 }) })
  })

  it('cópia desatualizada: sem registro, ou o evento mudou depois dela', () => {
    expect(isStale(undefined, 100)).toBe(true)
    expect(isStale(record({ projectUpdatedAt: 500 }), 500)).toBe(false)
    expect(isStale(record({ projectUpdatedAt: 500 }), 501)).toBe(true)
  })
})

describe('exportar por download (sem seletor de arquivo)', () => {
  it('é um tipo próprio no registro; tipo desconhecido continua recusado', () => {
    expect(sanitizeBackupRecord(record({ kind: 'download' }))).toEqual(record({ kind: 'download' }))
    for (const kind of ['Download', 'downloaded', 'baixado', '', null, 1]) {
      expect(sanitizeBackupRecord({ ...record(), kind }), String(kind)).toBeNull()
    }
    expect(sanitizeBackupLog({ a: record({ kind: 'download' }) })).toEqual({ a: record({ kind: 'download' }) })
  })

  it('não conta como cópia em dia: nada confirma que o arquivo foi salvo', () => {
    expect(isStale(record({ kind: 'download', projectUpdatedAt: 500 }), 500)).toBe(true)
    expect(isStale(record({ kind: 'manual', projectUpdatedAt: 500 }), 500)).toBe(false)
    expect(isStale(record({ kind: 'auto', projectUpdatedAt: 500 }), 500)).toBe(false)
  })

  it('a cópia automática copia assim mesmo', () => {
    const now = 10 * MIN
    const input: CopyCheckInput = {
      now,
      folderReady: true,
      mode: 'edit',
      activeCount: 0,
      copying: false,
      calmSince: 0,
      retryAt: 0,
      pending: [{ projectId: 'p1', changedAt: now - 3 * MIN, updatedAt: 900 }],
      log: { p1: record({ kind: 'download', projectUpdatedAt: 900 }) },
    }
    expect(decideCopy(input)).toEqual({ action: 'copy', projectId: 'p1' })
  })

  it('não toma o lugar de uma cópia confirmada que já tem esta versão do evento', () => {
    const confirmed = record({ kind: 'auto', projectUpdatedAt: 500, at: 1000 })
    const download = (projectUpdatedAt: number) => record({ kind: 'download', projectUpdatedAt, at: 2000 })
    expect(withRecord({ p1: confirmed }, 'p1', download(500))).toEqual({ p1: confirmed })
    expect(withRecord({ p1: record({ kind: 'manual', projectUpdatedAt: 600 }) }, 'p1', download(500)).p1.kind).toBe('manual')
    // Download de uma versão mais nova, ou depois de outro download: entra.
    expect(withRecord({ p1: confirmed }, 'p1', download(600))).toEqual({ p1: download(600) })
    expect(withRecord({ p1: download(500) }, 'p1', download(500)).p1).toEqual(download(500))
    expect(withRecord({}, 'p1', download(500))).toEqual({ p1: download(500) })
    // Cópia confirmada depois de um download sempre entra.
    expect(withRecord({ p1: download(600) }, 'p1', confirmed)).toEqual({ p1: confirmed })
  })
})

describe('quando copiar', () => {
  const now = 10 * MIN
  const base: CopyCheckInput = {
    now,
    folderReady: true,
    mode: 'edit',
    activeCount: 0,
    copying: false,
    calmSince: 0,
    retryAt: 0,
    pending: [{ projectId: 'p1', changedAt: now - 3 * MIN, updatedAt: 900 }],
    log: { p1: record({ projectUpdatedAt: 500 }) },
  }

  it('evento mudou, pasta pronta, modo edição e silêncio, 2 min depois da última mudança: copia', () => {
    expect(decideCopy(base)).toEqual({ action: 'copy', projectId: 'p1' })
  })

  it('no ao vivo nunca copia; com som tocando (prévia incluída), espera o silêncio', () => {
    expect(decideCopy({ ...base, mode: 'live' })).toEqual({ action: 'blocked', reason: 'live' })
    expect(decideCopy({ ...base, activeCount: 1 })).toEqual({ action: 'blocked', reason: 'playing' })
    expect(decideCopy({ ...base, copying: true })).toEqual({ action: 'blocked', reason: 'copying' })
  })

  it('mudança recente: espera os 2 min a partir da última mudança', () => {
    const changedAt = now - 30_000
    expect(decideCopy({ ...base, pending: [{ projectId: 'p1', changedAt, updatedAt: 900 }] })).toEqual({
      action: 'later',
      at: changedAt + AUTO_COPY.debounceMs,
      projectId: 'p1',
    })
  })

  it('o som acabou de parar: espera o silêncio firmar; depois de uma falha, espera a nova tentativa', () => {
    expect(decideCopy({ ...base, calmSince: now - 1000 })).toEqual({
      action: 'later',
      at: now - 1000 + AUTO_COPY.quietMs,
      projectId: 'p1',
    })
    expect(decideCopy({ ...base, retryAt: now + MIN })).toEqual({ action: 'later', at: now + MIN, projectId: 'p1' })
  })

  it('sem mudança desde a última cópia, ou sem pasta autorizada: nada a fazer', () => {
    expect(decideCopy({ ...base, log: { p1: record({ projectUpdatedAt: 900 }) } })).toEqual({ action: 'none' })
    expect(decideCopy({ ...base, pending: [] })).toEqual({ action: 'none' })
    expect(decideCopy({ ...base, folderReady: false })).toEqual({ action: 'none' })
    // Nunca copiado: conta como mudado.
    expect(decideCopy({ ...base, log: {} })).toEqual({ action: 'copy', projectId: 'p1' })
  })

  it('vários eventos esperando: vai primeiro o de mudança mais antiga', () => {
    const pending = [
      { projectId: 'p2', changedAt: now - 5 * MIN, updatedAt: 50 },
      { projectId: 'p1', changedAt: now - 3 * MIN, updatedAt: 900 },
    ]
    expect(decideCopy({ ...base, pending })).toEqual({ action: 'copy', projectId: 'p2' })
  })

  it('nova tentativa: 1 min, dobrando a cada falha seguida, até 15 min', () => {
    expect([1, 2, 3, 4, 5, 9].map((failures) => retryDelay(failures))).toEqual([MIN, 2 * MIN, 4 * MIN, 8 * MIN, 15 * MIN, 15 * MIN])
    // Base menor (os testes do serviço usam milissegundos): continua dobrando.
    expect([1, 2, 3].map((failures) => retryDelay(failures, 30))).toEqual([30, 60, 120])
  })
})

describe('mensagens', () => {
  it('erro da gravação vira causa clara (e diz quando é permissão)', () => {
    expect(describeCopyError(new DOMException('x', 'NotFoundError')).message).toMatch(/pasta não foi encontrada/)
    expect(describeCopyError(new DOMException('x', 'NotAllowedError'))).toEqual({
      message: 'Sem permissão para gravar na pasta.',
      access: 'prompt',
    })
    expect(describeCopyError(new DOMException('x', 'QuotaExceededError')).message).toBe('O disco da pasta está cheio.')
    expect(describeCopyError(new Error('No space left on device')).message).toBe('O disco da pasta está cheio.')
    expect(describeCopyError(new DOMException('x', 'NoModificationAllowedError')).message).toMatch(/outro programa/)
    expect(describeCopyError(new BackupError('Os áudios deste evento passam de 2 GB.')).message).toBe('Os áudios deste evento passam de 2 GB.')
    expect(describeCopyError(new Error('falhou')).message).toBe('Não foi possível gravar a cópia (falhou).')
  })

  it('hora da cópia: hoje, ontem ou a data', () => {
    const now = new Date(2026, 11, 3, 18, 0).getTime()
    expect(formatCopyTime(new Date(2026, 11, 3, 14, 32).getTime(), now)).toBe('hoje às 14:32')
    expect(formatCopyTime(new Date(2026, 11, 2, 9, 5).getTime(), now)).toBe('ontem às 09:05')
    expect(formatCopyTime(new Date(2026, 10, 28, 21, 15).getTime(), now)).toBe('em 28/11 às 21:15')
  })

  it('a seção mostra um estado claro', () => {
    const now = new Date(2026, 11, 3, 18, 0).getTime()
    const view = (patch: Partial<AutoCopyViewInput>) =>
      describeAutoCopy({
        access: 'granted',
        copying: false,
        progress: 0,
        error: null,
        blocked: null,
        dueAt: null,
        record: record({ at: new Date(2026, 11, 3, 14, 32).getTime() }),
        stale: false,
        now,
        ...patch,
      })
    expect(view({})).toMatchObject({ tone: 'ok', text: 'Em dia. Última cópia hoje às 14:32.' })
    expect(view({ record: record({ at: new Date(2026, 11, 3, 14, 32).getTime(), kind: 'manual' }) }).text).toContain('(exportada)')
    expect(view({ copying: true, progress: 0.456 })).toMatchObject({ label: 'Copiando…', text: 'Copiando o evento… 45%' })
    expect(view({ stale: true, blocked: 'playing' }).text).toBe('Há mudanças para copiar: esperando o silêncio.')
    expect(view({ stale: true, dueAt: new Date(2026, 11, 3, 18, 2).getTime() }).text).toContain('por volta das 18:02')
    expect(view({ error: 'O disco da pasta está cheio.' })).toMatchObject({ tone: 'bad', label: 'Falhou' })
    expect(view({ access: 'prompt' })).toMatchObject({ tone: 'warn', label: 'Precisa reautorizar' })
    expect(view({ access: 'denied' })).toMatchObject({ tone: 'bad', label: 'Sem permissão' })
    expect(view({ access: 'none' })).toMatchObject({ tone: 'off', label: 'Desligada' })
    expect(view({ access: 'unsupported' }).text).toContain('Exportar')
  })

  it('aviso do cabeçalho só quando ligada e falhando ou sem permissão', () => {
    expect(autoCopyProblem('granted', null)).toBeNull()
    expect(autoCopyProblem('none', null)).toBeNull()
    expect(autoCopyProblem('unsupported', 'x')).toBeNull()
    expect(autoCopyProblem('granted', 'O disco da pasta está cheio.')).toContain('cheio')
    expect(autoCopyProblem('prompt', null)).toContain('reautorizada')
    expect(autoCopyProblem('denied', null)).toContain('Sem permissão')
  })
})
