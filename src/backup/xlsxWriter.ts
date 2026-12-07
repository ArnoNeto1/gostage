import JSZip from 'jszip'
import type { EcadForm, EcadHeader } from '../app/ecadReport'

// Planilha .xlsx mínima no desenho do formulário "Repertório Musical Show" do ECAD (modelo Arr008, versão
// 1.2024): uma aba "Plan1", colunas A a N, textos inline (sem tabela de textos compartilhados).

const ROWS = 31
const FIRST_ROW = 8
const LAST_ROW = FIRST_ROW + ROWS - 1 // 38
const LAW_ROW = LAST_ROW + 1 // 39
const VERSION_ROW = LAW_ROW + 2 // 41

const LAW_TEXT =
  'Transcrição do Art. 68 §6º da Lei nº 9610/98, com nova redação dada pela Lei 12.853/13: "O usuário entregará à entidade responsável pela arrecadação dos direitos relativos à execução ou exibição pública, imediatamente após o ato de comunicação ao público, relação completa das obras e fonogramas utilizados, e a tornará pública e de livre acesso, juntamente com os valores pagos, em seu sítio eletrônico ou, em não havendo este, no local da comunicação e em sua sede."'

// Estilos (índices em cellXfs de styles.xml).
const S_NORMAL = 0
const S_BOLD = 1
const S_TITLE = 2
const S_WRAP = 3
const S_BOX = 4
const S_BOX_NUM = 5
const S_BOX_HEAD = 6

type Cell = { col: string; style: number; text?: string; num?: number }

const COLS = 'ABCDEFGHIJKLMN'.split('')
const COL_WIDTHS = [6, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 8, 14]

const MERGES = [
  'B3:H3', 'J3:N3', 'B4:N4', 'B5:G5', 'I5:L5', 'D6:J6', 'L6:N6', 'B7:G7', 'H7:M7',
  ...Array.from({ length: ROWS }, (_, i) => [`B${FIRST_ROW + i}:G${FIRST_ROW + i}`, `H${FIRST_ROW + i}:M${FIRST_ROW + i}`]).flat(),
  `A${LAW_ROW}:N${LAW_ROW}`,
]

/**
 * Deixa o texto bem formado (surrogate solto, de um emoji cortado pelo limite de caracteres, vira U+FFFD: sem
 * isso o UTF-8 sai inválido e o Excel recusa a planilha), remove o que o XML 1.0 não aceita e escapa os
 * cinco caracteres especiais.
 */
export function xmlEscape(s: string): string {
  return (
    s
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  )
}

/** 'YYYY-MM-DD' -> 'dd/mm/aaaa'; o que não tiver esse formato segue como está. */
export function brDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso
}

function cellXml(row: number, c: Cell): string {
  const ref = `${c.col}${row}`
  if (c.num !== undefined) return `<c r="${ref}" s="${c.style}"><v>${c.num}</v></c>`
  if (c.text === undefined || c.text === '') return `<c r="${ref}" s="${c.style}"/>`
  return `<c r="${ref}" s="${c.style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(c.text)}</t></is></c>`
}

function sheetXml(form: EcadForm, h: EcadHeader): string {
  const rows = new Map<number, Cell[]>()
  const put = (row: number, c: Cell): void => {
    rows.set(row, [...(rows.get(row) ?? []), c])
  }
  const label = (row: number, col: string, text: string): void => put(row, { col, style: S_BOLD, text })
  const value = (row: number, col: string, text: string): void => put(row, { col, style: S_NORMAL, text })

  put(1, { col: 'A', style: S_TITLE, text: 'Repertório Musical Show' })
  label(3, 'A', 'Evento:'); value(3, 'B', h.evento); label(3, 'I', 'Data do evento:'); value(3, 'J', brDate(h.data))
  label(4, 'A', 'Intérprete:'); value(4, 'B', h.interprete)
  label(5, 'A', 'Local:'); value(5, 'B', h.local); label(5, 'H', 'Cidade:'); value(5, 'I', h.cidade)
  label(5, 'M', 'UF:'); value(5, 'N', h.uf)
  label(6, 'A', 'Produtor/Responsável pelo evento:'); value(6, 'D', h.responsavel)
  label(6, 'K', 'Telefone:'); value(6, 'L', h.telefone)
  put(7, { col: 'A', style: S_BOX_HEAD, text: 'Nº' })
  put(7, { col: 'B', style: S_BOX_HEAD, text: 'Título das músicas' })
  put(7, { col: 'H', style: S_BOX_HEAD, text: 'Referência autoral' })
  put(7, { col: 'N', style: S_BOX_HEAD, text: 'Uso do Ecad' })
  for (let i = 0; i < ROWS; i++) {
    const row = FIRST_ROW + i
    const line = form.lines[i]
    if (line) {
      put(row, { col: 'A', style: S_BOX_NUM, num: form.first + i })
      put(row, { col: 'B', style: S_BOX, text: line.title })
      put(row, { col: 'H', style: S_BOX, text: line.authors })
    } else {
      put(row, { col: 'A', style: S_BOX_NUM })
      put(row, { col: 'B', style: S_BOX })
      put(row, { col: 'H', style: S_BOX })
    }
    put(row, { col: 'N', style: S_BOX })
  }
  put(LAW_ROW, { col: 'A', style: S_WRAP, text: LAW_TEXT })
  value(VERSION_ROW, 'A', 'Versão: 1.2024')
  value(VERSION_ROW, 'N', 'Arr008')

  const heights: Record<number, number> = { 1: 24, [LAW_ROW]: 62 }
  const body = [...rows.keys()]
    .sort((a, b) => a - b)
    .map((r) => {
      const cells = rows.get(r)!.sort((a, b) => COLS.indexOf(a.col) - COLS.indexOf(b.col))
      const ht = heights[r] ? ` ht="${heights[r]}" customHeight="1"` : ''
      return `<row r="${r}"${ht}>${cells.map((c) => cellXml(r, c)).join('')}</row>`
    })
    .join('')
  const cols = COL_WIDTHS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  const merges = MERGES.map((m) => `<mergeCell ref="${m}"/>`).join('')
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="A1:N${VERSION_ROW}"/>` +
    `<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${body}</sheetData>` +
    `<mergeCells count="${MERGES.length}">${merges}</mergeCells>` +
    '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
    '<pageSetup paperSize="9" orientation="portrait" fitToHeight="0"/></worksheet>'
  )
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

const CONTENT_TYPES =
  XML_HEAD +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '</Types>'

const ROOT_RELS =
  XML_HEAD +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>'

const WORKBOOK =
  XML_HEAD +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="Plan1" sheetId="1" r:id="rId1"/></sheets></workbook>'

const WORKBOOK_RELS =
  XML_HEAD +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>'

// 0 normal; 1 negrito; 2 título; 3 texto corrido; 4 caixa; 5 caixa centralizada; 6 cabeçalho da tabela.
const STYLES =
  XML_HEAD +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="14"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="7">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

/** O .xlsx de um formulário do ECAD, pronto para gravar em arquivo. */
export async function ecadWorkbook(form: EcadForm, header: EcadHeader): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', CONTENT_TYPES)
  zip.file('_rels/.rels', ROOT_RELS)
  zip.file('xl/workbook.xml', WORKBOOK)
  zip.file('xl/_rels/workbook.xml.rels', WORKBOOK_RELS)
  zip.file('xl/worksheets/sheet1.xml', sheetXml(form, header))
  zip.file('xl/styles.xml', STYLES)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
