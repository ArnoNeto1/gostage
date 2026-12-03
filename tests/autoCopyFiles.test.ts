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

const ID = '3f9a1c2e-7b4d-4e1a-9c3f-0a1b2c3d4e5f'
const OTHER = '77aa00bb-0000-4000-8000-000000000000'
const day = (d: number): Date => new Date(2026, 11, d, 14, 32)
const copy = (name: string, id: string, d: number): string => autoCopyFileName(name, id, day(d))

describe('nome da cópia automática', () => {
  it('nome do evento + id curto + dia, terminando em .stagecue.zip', () => {
    expect(autoCopyFileName('Formatura São José', ID, day(3))).toBe('Formatura São José (3f9a1c2e) 2026-12-03.stagecue.zip')
    expect(isoDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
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

  it('o padrão é estrito: só casa o nome que a cópia automática grava', () => {
    expect(parseAutoCopyName(copy('Formatura (turma A) 2025-01-01', ID, 3))).toEqual({ eventId: '3f9a1c2e', day: '2026-12-03' })
    for (const name of [
      'formatura-sao-jose-2026-12-03.stagecue.zip', // exportação manual
      'Formatura (3f9a1c2e) 2026-12-03.stagecue.zip.crswap', // temporário do Chrome
      'Formatura (3f9a1c2e) 2026-12-03.STAGECUE.ZIP',
      'Formatura (3F9A1C2E) 2026-12-03.stagecue.zip',
      'Formatura (3f9a1c2) 2026-12-03.stagecue.zip',
      'Formatura (3f9a1c2e)2026-12-03.stagecue.zip',
      '(3f9a1c2e) 2026-12-03.stagecue.zip',
      'Formatura (3f9a1c2e) 2026-13-01.stagecue.zip',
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
      'formatura-2026-12-01.stagecue.zip', // exportada à mão: fica
      'Formatura (3f9a1c2e) 2026-12-01.stagecue.zip.crswap', // temporário: fica
      'Formatura (3f9a1c2e) 2026-02-30.stagecue.zip', // "data" que não existe: não é nossa
      'notas.txt',
    ]
    expect(KEEP_DAYS).toBe(3)
    expect(copiesToRemove(files, ID, kept).sort()).toEqual([copy('Formatura', ID, 1), copy('Formatura', ID, 5)].sort())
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
