import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { buildEcadReport, forms, logDays, missing, type EcadHeader, type EcadLine, type EcadReport } from '../src/app/ecadReport'
import type { PlayLogEntry } from '../src/app/playLog'
import { ecadWorkbook, xmlEscape } from '../src/backup/xlsxWriter'
import type { Project } from '../src/domain/types'

const at = (d: string, h: number, m = 0): string => {
  const [y, mo, da] = d.split('-').map(Number)
  return new Date(y, mo - 1, da, h, m).toISOString()
}
let n = 0
const entry = (over: Partial<PlayLogEntry> = {}): PlayLogEntry => ({
  id: `e${++n}`,
  at: at('2026-03-10', 20),
  kind: 'cue',
  refId: 'c1',
  title: 'Snap',
  authors: 'Snap A',
  playedMs: 30000,
  live: true,
  ...over,
})
interface Song {
  id: string
  songTitle: string
  songAuthors: string
}
const project = (cues: Song[] = [], pads: Song[] = []): Project => ({ cues, pads }) as unknown as Project

describe('buildEcadReport', () => {
  it('o dia do evento vai até as 6 h da manhã seguinte, em hora local, em ordem', () => {
    const log = [
      entry({ id: 'x', at: at('2026-03-11', 0, 10) }),
      entry({ id: 'b', at: at('2026-03-10', 23, 30) }),
      entry({ id: 'n', at: at('2026-03-11', 6, 10) }),
      entry({ id: 'a', at: at('2026-03-10', 19) }),
      entry({ id: 'y', at: at('2026-03-11', 1, 30) }),
      entry({ id: 'm', at: at('2026-03-10', 5, 59) }),
    ]
    const r = buildEcadReport(log, '2026-03-10', project())
    expect(r.day).toBe('2026-03-10')
    expect(r.lines.map((l) => l.entryId)).toEqual(['a', 'b', 'x', 'y'])
    expect(buildEcadReport(log, '2026-03-11', project()).lines.map((l) => l.entryId)).toEqual(['n'])
    expect(buildEcadReport(log, '2026-03-09', project()).lines.map((l) => l.entryId)).toEqual(['m'])
  })

  it('a marcação guardada na linha vence a regra padrão, nos dois sentidos', () => {
    const log = [
      entry({ id: 'v', live: true, excluded: true }),
      entry({ id: 'r', live: false, excluded: false }),
      entry({ id: 'l', live: true }),
      entry({ id: 'e', live: false }),
    ]
    const l = buildEcadReport(log, '2026-03-10', project()).lines
    expect(l.map((x) => [x.entryId, x.checked])).toEqual([
      ['v', false],
      ['r', true],
      ['l', true],
      ['e', false],
    ])
  })

  it('faixa com o áudio trocado depois de tocar: vale a foto; mesmo áudio ou linha antiga: vale o atual', () => {
    const log = [
      entry({ id: 'same', refId: 'c1', assetId: 'A1' }),
      entry({ id: 'swapped', refId: 'c2', assetId: 'A1', title: 'Foto', authors: 'Foto A' }),
      entry({ id: 'old', refId: 'c3', title: 'Foto3', authors: 'Foto3 A' }),
      entry({ id: 'pad', kind: 'pad', refId: 'p1', assetId: 'P1', title: 'Foto4', authors: 'Foto4 A' }),
    ]
    const proj = {
      cues: [
        { id: 'c1', assetId: 'A1', songTitle: 'Novo', songAuthors: 'Autor' },
        { id: 'c2', assetId: 'A2', songTitle: 'Outra', songAuthors: 'Outro' },
        { id: 'c3', assetId: 'A9', songTitle: 'Atual3', songAuthors: 'Autor3' },
      ],
      pads: [{ id: 'p1', assetId: 'P2', songTitle: 'Pad outro', songAuthors: 'X' }],
    } as unknown as Project
    const l = buildEcadReport(log, '2026-03-10', proj).lines
    expect(l.map((x) => [x.title, x.authors, x.linked])).toEqual([
      ['Novo', 'Autor', true],
      ['Foto', 'Foto A', false],
      ['Atual3', 'Autor3', true],
      ['Foto4', 'Foto4 A', false],
    ])
  })

  it('valores atuais da faixa ou do efeito vencem a foto; vazio usa a foto', () => {
    const log = [
      entry({ id: '1', kind: 'cue', refId: 'c1' }),
      entry({ id: '2', kind: 'pad', refId: 'p1' }),
      entry({ id: '3', kind: 'cue', refId: 'c2', title: 'Foto', authors: 'Foto A' }),
      entry({ id: '4', kind: 'cue', refId: 'p1', title: 'Foto2', authors: 'Foto2 A' }),
    ]
    const proj = project(
      [
        { id: 'c1', songTitle: 'Novo', songAuthors: 'Autor Novo' },
        { id: 'c2', songTitle: '', songAuthors: '' },
      ],
      [{ id: 'p1', songTitle: 'Pad Novo', songAuthors: '' }],
    )
    const l = buildEcadReport(log, '2026-03-10', proj).lines
    expect([l[0].title, l[0].authors]).toEqual(['Novo', 'Autor Novo'])
    expect([l[1].title, l[1].authors]).toEqual(['Pad Novo', 'Snap A'])
    expect([l[2].title, l[2].authors]).toEqual(['Foto', 'Foto A'])
    expect([l[3].title, l[3].authors]).toEqual(['Foto2', 'Foto2 A'])
  })

  it('ensaio começa desmarcado só se o dia tem linha ao vivo', () => {
    const mixed = buildEcadReport([entry({ id: 'r', live: false }), entry({ id: 'l', live: true })], '2026-03-10', project())
    expect(mixed.lines.map((l) => l.checked)).toEqual([false, true])
    const onlyRehearsal = buildEcadReport([entry({ live: false })], '2026-03-10', project())
    expect(onlyRehearsal.lines[0].checked).toBe(true)
  })
})

describe('xmlEscape com texto partido', () => {
  it('surrogate solto (emoji cortado) vira U+FFFD; emoji inteiro e texto comum ficam', () => {
    expect(xmlEscape('Valsa \uD83D fim')).toBe('Valsa \uFFFD fim')
    expect(xmlEscape('a\uDE00b')).toBe('a\uFFFDb')
    expect(xmlEscape('ok \uD83D\uDE00 &')).toBe('ok \uD83D\uDE00 &amp;')
    expect(xmlEscape('x\uFFFE\uFFFFy\u0001')).toBe('xy')
  })
})

describe('logDays', () => {
  it('dias distintos, mais recente primeiro', () => {
    const log = [entry({ at: at('2026-03-10', 20) }), entry({ at: at('2026-03-12', 7) }), entry({ at: at('2026-03-10', 22) })]
    expect(logDays(log)).toEqual(['2026-03-12', '2026-03-10'])
  })

  it('cerimônia que passa da meia-noite é um dia só, com a data de início', () => {
    const log = [entry({ at: at('2026-03-10', 19) }), entry({ at: at('2026-03-10', 23, 30) }), entry({ at: at('2026-03-11', 1, 30) })]
    expect(logDays(log)).toEqual(['2026-03-10'])
    expect(logDays([entry({ at: at('2026-03-11', 6, 10) })])).toEqual(['2026-03-11'])
  })
})

const line = (i: number, over: Partial<EcadLine> = {}): EcadLine => ({
  entryId: `l${i}`,
  at: '',
  kind: 'cue',
  refId: 'c',
  title: `T${i}`,
  authors: `A${i}`,
  live: true,
  checked: true,
  ...over,
})

describe('forms', () => {
  it('40 linhas: 2 formulários, o segundo começa em 32', () => {
    const report: EcadReport = { day: '2026-03-10', lines: Array.from({ length: 40 }, (_, i) => line(i)) }
    expect(forms(report).map((x) => [x.first, x.lines.length])).toEqual([
      [1, 31],
      [32, 9],
    ])
  })

  it('linhas desmarcadas ficam fora; nenhuma marcada dá []', () => {
    const report: EcadReport = { day: 'd', lines: [line(1), line(2, { checked: false }), line(3)] }
    expect(forms(report)[0].lines.map((l) => l.title)).toEqual(['T1', 'T3'])
    expect(forms({ day: 'd', lines: [line(1, { checked: false })] })).toEqual([])
  })
})

const header: EcadHeader = {
  evento: 'Formatura',
  data: '2026-03-10',
  interprete: 'Banda X',
  local: 'Clube',
  cidade: 'Natal',
  uf: 'RN',
  responsavel: 'Fulano',
  telefone: '8499',
}

describe('missing', () => {
  it('cabeçalho primeiro, depois linhas marcadas', () => {
    const report: EcadReport = {
      day: 'd',
      lines: [line(1, { authors: '' }), line(2, { title: ' ' }), line(3, { authors: '', checked: false })],
    }
    expect(missing(report, { ...header, local: '', telefone: '' })).toEqual([
      'Falta preencher: Local',
      'Falta preencher: Telefone',
      'Sem autores: T1',
      'Sem título: linha 2',
    ])
  })

  it('tudo preenchido: vazio', () => {
    expect(missing({ day: 'd', lines: [line(1)] }, header)).toEqual([])
  })
})

describe('ecadWorkbook', () => {
  const sheetOf = async (form: Parameters<typeof ecadWorkbook>[0], h = header) => {
    const zip = await JSZip.loadAsync(await ecadWorkbook(form, h))
    return { zip, xml: await zip.file('xl/worksheets/sheet1.xml')!.async('string') }
  }
  const cell = (xml: string, ref: string): string | null => {
    const m = new RegExp(`<c r="${ref}"[^>]*?(?:/>|>(.*?)</c>)`, 's').exec(xml)
    if (!m) return null
    const body = m[1] ?? ''
    const t = /<t[^>]*>(.*?)<\/t>/s.exec(body)
    if (t) return t[1]
    const v = /<v>(.*?)<\/v>/.exec(body)
    return v ? v[1] : ''
  }

  it('rótulos e valores nas células certas; uma planilha Plan1; mesclagens', async () => {
    const { zip, xml } = await sheetOf({ first: 1, lines: [line(1, { title: 'Música Um', authors: 'Autor Um' })] })
    for (const f of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml', 'xl/styles.xml']) {
      expect(zip.file(f), f).not.toBeNull()
    }
    const wb = await zip.file('xl/workbook.xml')!.async('string')
    expect(wb.match(/<sheet /g)).toHaveLength(1)
    expect(wb).toContain('name="Plan1"')
    const exp: Record<string, string> = {
      A1: 'Repertório Musical Show',
      A3: 'Evento:',
      B3: 'Formatura',
      I3: 'Data do evento:',
      J3: '10/03/2026',
      A4: 'Intérprete:',
      B4: 'Banda X',
      A5: 'Local:',
      B5: 'Clube',
      H5: 'Cidade:',
      I5: 'Natal',
      M5: 'UF:',
      N5: 'RN',
      A6: 'Produtor/Responsável pelo evento:',
      D6: 'Fulano',
      K6: 'Telefone:',
      L6: '8499',
      A7: 'Nº',
      B7: 'Título das músicas',
      H7: 'Referência autoral',
      N7: 'Uso do Ecad',
      B8: 'Música Um',
      H8: 'Autor Um',
      A41: 'Versão: 1.2024',
      N41: 'Arr008',
    }
    for (const [ref, v] of Object.entries(exp)) expect(cell(xml, ref), ref).toBe(v)
    expect(xml).toMatch(/<c r="A8"[^>]*><v>1<\/v>/)
    expect(cell(xml, 'A39')).toContain('Transcrição do Art. 68 §6º da Lei nº 9610/98, com nova redação dada pela Lei 12.853/13:')
    expect(cell(xml, 'A39')).toContain('em sua sede.&quot;')
    for (const r of ['B3:H3', 'J3:N3', 'B4:N4', 'B5:G5', 'I5:L5', 'D6:J6', 'L6:N6', 'B7:G7', 'H7:M7', 'B8:G8', 'H8:M8', 'B38:G38', 'H38:M38', 'A39:N39']) {
      expect(xml, r).toContain(`<mergeCell ref="${r}"/>`)
    }
    expect(xml).not.toMatch(/<c r="A9"[^>]*><v>/)
  })

  it('numeração do segundo formulário continua', async () => {
    const { xml } = await sheetOf({ first: 32, lines: [line(1), line(2)] })
    expect(xml).toMatch(/<c r="A8"[^>]*><v>32<\/v>/)
    expect(xml).toMatch(/<c r="A9"[^>]*><v>33<\/v>/)
    expect(xml).not.toMatch(/<c r="A10"[^>]*><v>/)
  })

  it('escape de & < > " \' e acentos; controles removidos', async () => {
    const t = 'Rock & Roll <ao vivo> "Ção" \'x\'\u0001\u0008'
    const { xml } = await sheetOf({ first: 1, lines: [line(1, { title: t })] })
    expect(xml).toContain('Rock &amp; Roll &lt;ao vivo&gt; &quot;Ção&quot; &apos;x&apos;')
    // eslint-disable-next-line no-control-regex
    expect(xml).not.toMatch(/[\u0000-\u0008]/)
    const zip = await JSZip.loadAsync(await ecadWorkbook({ first: 1, lines: [] }, { ...header, evento: 'Café & Cia' }))
    expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('Café &amp; Cia')
  })
})
