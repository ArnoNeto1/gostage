import { describe, expect, it } from 'vitest'
import {
  KEEP_DAYS,
  autoCopyFileName,
  copiesToRemove,
  isoDay,
  parseAutoCopyName,
  safeEventName,
  shortEventId,
} from '../src/backup/autoCopyFiles'
import { BACKUP_EXTENSION } from '../src/backup/format'

const ID = '3f9a1c2e-7b4d-4e1a-9c3f-0a1b2c3d4e5f'
const OTHER = '77aa00bb-0000-4000-8000-000000000000'
const day = (d: number): Date => new Date(2026, 11, d, 14, 32)
const copy = (name: string, id: string, d: number): string => autoCopyFileName(name, id, day(d))
/** A mesma cópia como a 0.4.0 (StageCue) gravava: só o final muda. */
const legacy = (name: string, id: string, d: number): string => copy(name, id, d).replace(/\.gostage\.zip$/, '.stagecue.zip')

describe('nome da cópia automática', () => {
  it('nome do evento + id curto + dia, terminando em .gostage.zip', () => {
    expect(autoCopyFileName('Formatura São José', ID, day(3))).toBe('Formatura São José (3f9a1c2e) 2026-12-03.gostage.zip')
    expect(autoCopyFileName('Formatura', ID, day(3)).endsWith(BACKUP_EXTENSION)).toBe(true)
    expect(isoDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })

  it('reconhece também o nome que a 0.4.0 (StageCue) gravava, com .stagecue.zip', () => {
    expect(legacy('Formatura São José', ID, 3)).toBe('Formatura São José (3f9a1c2e) 2026-12-03.stagecue.zip')
    expect(parseAutoCopyName(legacy('Formatura', ID, 3))).toEqual({ eventId: '3f9a1c2e', day: '2026-12-03' })
    expect(parseAutoCopyName(copy('Formatura', ID, 3))).toEqual({ eventId: '3f9a1c2e', day: '2026-12-03' })
  })

  it('tira o que o Windows não aceita (e o ponto), enxuga espaços e nunca fica vazio', () => {
    expect(safeEventName('Formatura: 9º "A"/B? <noite>|*')).toBe('Formatura 9º A B noite')
    expect(safeEventName('Sr. João\tda\u0001Silva   ')).toBe('Sr João da Silva')
    expect(safeEventName('CON.txt')).toBe('CON txt')
    expect(safeEventName('  ...  ')).toBe('Evento')
    expect(safeEventName('')).toBe('Evento')
  })

  it('corta com folga (60 caracteres) sem partir acento composto nem emoji', () => {
    const long = `${'a'.repeat(59)}🎓 e mais um pouco`
    expect(safeEventName(long)).toBe(`${'a'.repeat(59)}🎓`)
    expect(Array.from(safeEventName('x'.repeat(300)))).toHaveLength(60)
    // "é" decomposto (e + acento) vira um caractere só (NFC).
    expect(safeEventName('Café')).toBe('Café')
  })

  it('id curto: os 8 primeiros do UUID; id fora do comum vira um resumo estável de 8 caracteres', () => {
    expect(shortEventId(ID)).toBe('3f9a1c2e')
    expect(shortEventId('ABCDEF12-0000')).toBe('abcdef12')
    const odd = shortEventId('x-1')
    expect(odd).toMatch(/^[0-9a-f]{8}$/)
    expect(shortEventId('x-1')).toBe(odd)
    expect(shortEventId('x-2')).not.toBe(odd)
  })

  it('o padrão é estrito: só casa o nome que a cópia automática grava (o de agora ou o da 0.4.0)', () => {
    expect(parseAutoCopyName(copy('Formatura (turma A) 2025-01-01', ID, 3))).toEqual({ eventId: '3f9a1c2e', day: '2026-12-03' })
    for (const name of [
      'formatura-sao-jose-2026-12-03.gostage.zip', // exportação manual
      'formatura-sao-jose-2026-12-03.stagecue.zip', // exportação manual da 0.4.0
      'Formatura (3f9a1c2e) 2026-12-03.gostage.zip.crswap', // temporário do Chrome
      'Formatura (3f9a1c2e) 2026-12-03.stagecue.zip.crswap',
      'Formatura (3f9a1c2e) 2026-12-03.GOSTAGE.ZIP',
      'Formatura (3f9a1c2e) 2026-12-03.STAGECUE.ZIP',
      'Formatura (3f9a1c2e) 2026-12-03.gostage.stagecue.zip',
      'Formatura (3f9a1c2e) 2026-12-03.outroapp.zip',
      'Formatura (3F9A1C2E) 2026-12-03.gostage.zip',
      'Formatura (3f9a1c2) 2026-12-03.gostage.zip',
      'Formatura (3f9a1c2e)2026-12-03.gostage.zip',
      '(3f9a1c2e) 2026-12-03.gostage.zip',
      'Formatura (3f9a1c2e) 2026-13-01.gostage.zip',
      'Formatura (3f9a1c2e) 2026-02-30.stagecue.zip',
      'Formatura (3f9a1c2e) 2026-12-03.zip',
      'foto.jpg',
    ]) {
      expect(parseAutoCopyName(name), name).toBeNull()
    }
  })
})

describe('retenção: os 3 dias mais recentes de cada evento', () => {
  it('apaga só as cópias deste evento, no padrão e além dos 3 dias mais recentes', () => {
    const kept = copy('Formatura', ID, 10)
    const files = [
      kept,
      copy('Formatura', ID, 9),
      copy('Formatura', ID, 7), // terceiro dia com cópia (não precisa ser seguido)
      copy('Formatura', ID, 5), // sai
      copy('Formatura', ID, 1), // sai
      copy('Formatura', OTHER, 1), // outro evento: fica
      copy('Ensaio', OTHER, 2),
      'formatura-2026-12-01.gostage.zip', // exportada à mão: fica
      'Formatura (3f9a1c2e) 2026-12-01.gostage.zip.crswap', // temporário: fica
      'Formatura (3f9a1c2e) 2026-02-30.gostage.zip', // "data" que não existe: não é nossa
      'notas.txt',
    ]
    expect(KEEP_DAYS).toBe(3)
    expect(copiesToRemove(files, ID, kept).sort()).toEqual([copy('Formatura', ID, 1), copy('Formatura', ID, 5)].sort())
  })

  it('depois de atualizar da 0.4.0: as cópias .stagecue.zip do evento contam como dias e saem no tempo delas', () => {
    const kept = copy('Formatura', ID, 10)
    const files = [
      kept,
      legacy('Formatura', ID, 10), // a do mesmo dia, gravada pela 0.4.0: a de agora a substitui
      legacy('Formatura', ID, 9),
      copy('Formatura', ID, 8),
      legacy('Formatura', ID, 7), // quarto dia: sai
      legacy('Formatura', ID, 1), // sai
      legacy('Formatura', OTHER, 1), // outro evento: fica
      'formatura-2026-12-01.stagecue.zip', // exportada à mão na 0.4.0: fica
      `${legacy('Formatura', ID, 1)}.crswap`, // temporário: fica
      'Formatura (3f9a1c2e) 2026-12-01.STAGECUE.ZIP', // fora do padrão: fica
    ]
    expect(copiesToRemove(files, ID, kept).sort()).toEqual(
      [legacy('Formatura', ID, 10), legacy('Formatura', ID, 7), legacy('Formatura', ID, 1)].sort(),
    )
  })

  it('só cópias antigas na pasta: a de hoje (nova) fica e as antigas entram na conta dos 3 dias', () => {
    const kept = copy('Formatura', ID, 10)
    const files = [kept, legacy('Formatura', ID, 9), legacy('Formatura', ID, 8), legacy('Formatura', ID, 7)]
    expect(copiesToRemove(files, ID, kept)).toEqual([legacy('Formatura', ID, 7)])
    // A cópia recém-gravada nunca sai, nem com o nome antigo passado como "recém-gravada".
    expect(copiesToRemove([legacy('Formatura', ID, 10)], ID, legacy('Formatura', ID, 10))).toEqual([])
  })

  it('evento renomeado: a cópia do mesmo dia com o nome antigo sai; a de outros dias fica (dentro dos 3)', () => {
    const kept = copy('Formatura 2026', ID, 10)
    const files = [kept, copy('Formatura', ID, 10), copy('Formatura', ID, 9)]
    expect(copiesToRemove(files, ID, kept)).toEqual([copy('Formatura', ID, 10)])
  })

  it('nunca apaga a cópia recém-gravada, nem nada se o nome dela não casar com o padrão', () => {
    const kept = copy('Formatura', ID, 10)
    expect(copiesToRemove([kept], ID, kept)).toEqual([])
    expect(copiesToRemove([copy('Formatura', ID, 1)], ID, 'outro-nome.zip')).toEqual([])
    // Cópia de outro evento passada como "recém-gravada": nada sai.
    expect(copiesToRemove([copy('Formatura', ID, 1)], ID, copy('Ensaio', OTHER, 10))).toEqual([])
  })

  it('poucas cópias: nada sai', () => {
    const kept = copy('Formatura', ID, 10)
    expect(copiesToRemove([kept, copy('Formatura', ID, 9), copy('Formatura', ID, 8)], ID, kept)).toEqual([])
  })
})
