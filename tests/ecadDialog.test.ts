import { describe, expect, it, vi } from 'vitest'
import { ecadFileName, fillEmptySongs, songEditFor, songRefs } from '../src/app/ecadActions'
import { DEFAULT_ECAD } from '../src/domain/defaults'
import { sanitizeEcad, sanitizeProject } from '../src/domain/validation'
import type { Project } from '../src/domain/types'
import { XLSX_FILE, ZIP_FILE, chooseSaveTarget } from '../src/backup/exportZip'
import type { EcadLine } from '../src/app/ecadReport'

describe('cabeçalho do ECAD guardado no evento', () => {
  it('evento antigo (sem o campo) abre com os padrões', () => {
    const p = sanitizeProject({ id: 'p1', name: 'Formatura' })
    expect(p?.ecad).toEqual({ interprete: 'Diversos (música mecânica)', local: '', cidade: '', uf: '', responsavel: '', telefone: '' })
    expect(DEFAULT_ECAD.interprete).toBe('Diversos (música mecânica)')
  })

  it('lê os campos, corta em 200 caracteres, UF em 2 letras maiúsculas', () => {
    const ecad = sanitizeEcad({ local: 'x'.repeat(300), cidade: 'Recife', uf: 'pe-extra', responsavel: 'Ana', telefone: '(81) 9', interprete: 'DJ Neto' })
    expect(ecad.local).toHaveLength(200)
    expect(ecad).toMatchObject({ cidade: 'Recife', uf: 'PE', responsavel: 'Ana', telefone: '(81) 9', interprete: 'DJ Neto' })
  })

  it('valor estranho vira padrão', () => {
    expect(sanitizeEcad({ local: 5, interprete: null })).toEqual(DEFAULT_ECAD)
    expect(sanitizeEcad('lixo')).toEqual(DEFAULT_ECAD)
  })
})

describe('nome do arquivo da planilha', () => {
  it('ECAD - evento - dd-mm-aaaa.xlsx', () => {
    expect(ecadFileName('Formatura', '2026-03-10', 1, 1)).toBe('ECAD - Formatura - 10-03-2026.xlsx')
  })
  it('tira os caracteres que o Windows proíbe', () => {
    expect(ecadFileName('A\\B/C:D*E?F"G<H>I|J', '2026-03-10', 1, 1)).toBe('ECAD - ABCDEFGHIJ - 10-03-2026.xlsx')
  })
  it('mais de um formulário: parte N de M antes da extensão', () => {
    expect(ecadFileName('Baile', '2026-12-05', 2, 3)).toBe('ECAD - Baile - 05-12-2026 - parte 2 de 3.xlsx')
  })
  it('nome vazio vira "Evento"', () => {
    expect(ecadFileName('  ', '2026-12-05', 1, 1)).toBe('ECAD - Evento - 05-12-2026.xlsx')
  })
})

const project = (): Project =>
  ({
    cues: [
      { id: 'c1', assetId: 'a1', songTitle: '', songAuthors: '' },
      { id: 'c2', assetId: 'a2', songTitle: 'Já tem', songAuthors: '' },
      { id: 'c3', assetId: null, songTitle: '', songAuthors: '' },
    ],
    pads: [{ id: 'p1', assetId: 'a3', songTitle: '', songAuthors: 'Fulano' }],
  }) as unknown as Project

const line = (kind: 'cue' | 'pad', refId: string): EcadLine => ({ entryId: `e-${kind}-${refId}`, at: '', kind, refId, title: '', authors: '', live: true, checked: true })

describe('editar título e autores volta para a faixa ou o efeito', () => {
  it('faixa e efeito pelo tipo e id', () => {
    expect(songEditFor(project(), line('cue', 'c1'), 'songTitle', 'Hino')).toEqual({ kind: 'cue', id: 'c1', patch: { songTitle: 'Hino' } })
    expect(songEditFor(project(), line('pad', 'p1'), 'songAuthors', 'Beltrano')).toEqual({ kind: 'pad', id: 'p1', patch: { songAuthors: 'Beltrano' } })
  })
  it('null se a faixa não existe mais', () => {
    expect(songEditFor(project(), line('cue', 'zzz'), 'songTitle', 'x')).toBeNull()
  })
  it('null se a faixa ganhou outro áudio depois de tocar: a edição fica só na linha do relatório', () => {
    expect(songEditFor(project(), { ...line('cue', 'c1'), linked: false }, 'songTitle', 'x')).toBeNull()
    expect(songEditFor(project(), { ...line('cue', 'c1'), linked: true }, 'songTitle', 'x')).not.toBeNull()
  })
  it('songRefs: um por faixa/efeito, sem repetir', () => {
    expect(songRefs([line('cue', 'c1'), line('cue', 'c1'), line('pad', 'p1')])).toEqual([
      { kind: 'cue', id: 'c1' },
      { kind: 'pad', id: 'p1' },
    ])
  })
})

describe('Ler dos arquivos', () => {
  it('preenche só os campos vazios e só onde há etiqueta', () => {
    const tags = new Map([
      ['a1', { title: 'Etiqueta 1', authors: 'Autor 1' }],
      ['a2', { title: 'Outra', authors: 'Autor 2' }],
      ['a3', { title: 'Efeito', authors: 'Outro' }],
    ])
    const refs = songRefs([line('cue', 'c1'), line('cue', 'c2'), line('cue', 'c3'), line('pad', 'p1'), line('cue', 'sumiu')])
    expect(fillEmptySongs(project(), refs, tags)).toEqual([
      { kind: 'cue', id: 'c1', patch: { songTitle: 'Etiqueta 1', songAuthors: 'Autor 1' } },
      { kind: 'cue', id: 'c2', patch: { songAuthors: 'Autor 2' } },
      { kind: 'pad', id: 'p1', patch: { songTitle: 'Efeito' } },
    ])
  })
  it('etiqueta vazia não gera mudança', () => {
    expect(fillEmptySongs(project(), [{ kind: 'cue', id: 'c1' }], new Map([['a1', { title: '', authors: '' }]]))).toEqual([])
  })
})

describe('escolher onde salvar (por tipo de arquivo)', () => {
  it('o .zip mantém o tipo de antes; o .xlsx usa o tipo da planilha', async () => {
    const picker = vi.fn().mockRejectedValue(new DOMException('x', 'AbortError'))
    vi.stubGlobal('window', { showSaveFilePicker: picker })
    expect(await chooseSaveTarget('a.zip')).toBeNull()
    expect(picker.mock.calls[0][0].types[0]).toEqual({ description: 'Cópia de segurança do GoStage', accept: { 'application/zip': ['.zip'] } })
    expect(ZIP_FILE.extension).toBe('.zip')
    await chooseSaveTarget('a.xlsx', XLSX_FILE)
    expect(picker.mock.calls[1][0].types[0].accept).toEqual({ 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] })
    vi.unstubAllGlobals()
  })
})

describe('guardar o cabeçalho no evento aberto', () => {
  it('updateEcad grava, limpa a UF e fica fora do Desfazer', async () => {
    const { useProjectStore } = await import('../src/store/projectStore')
    const { createProject } = await import('../src/domain/defaults')
    useProjectStore.getState().setLoadedProject(createProject('Baile'), [])
    useProjectStore.getState().updateEcad({ cidade: 'Recife', uf: 'pernambuco' })
    const s = useProjectStore.getState()
    expect(s.project?.ecad).toMatchObject({ cidade: 'Recife', uf: 'PE', interprete: 'Diversos (música mecânica)' })
    expect(s.saveStatus).toBe('pending')
    expect(s.history.past).toHaveLength(0)
  })
})
