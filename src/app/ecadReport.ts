import type { Project } from '../domain/types'
import type { PlayLogEntry } from './playLog'

// O relatório do ECAD: o que tocou num dia do evento, em linhas que o operador confere, e o jeito de
// repartir as linhas marcadas nos formulários "Repertório Musical Show" (31 músicas por formulário).

export const ECAD_ROWS_PER_FORM = 31

export interface EcadHeader {
  evento: string
  /** 'YYYY-MM-DD'. */
  data: string
  interprete: string
  local: string
  cidade: string
  uf: string
  responsavel: string
  telefone: string
}

export interface EcadLine {
  entryId: string
  at: string
  kind: 'cue' | 'pad'
  refId: string
  title: string
  authors: string
  live: boolean
  checked: boolean
}

export interface EcadReport {
  /** 'YYYY-MM-DD', no relógio local. */
  day: string
  lines: EcadLine[]
}

export interface EcadForm {
  /** Nº da primeira linha deste formulário (1-based). */
  first: number
  lines: EcadLine[]
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** O dia local ('YYYY-MM-DD') de um instante ISO; `null` se a data for inválida. */
function localDay(iso: string): string | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** Os dias (locais) que têm registro, do mais recente para o mais antigo. */
export function logDays(log: PlayLogEntry[]): string[] {
  const days = new Set<string>()
  for (const e of log) {
    const d = localDay(e.at)
    if (d) days.add(d)
  }
  return [...days].sort().reverse()
}

/**
 * As linhas do dia, na ordem em que tocaram. Título e autores vêm da faixa/efeito de agora (o operador
 * costuma preencher os autores depois do evento); se estiverem vazios, vale a foto da hora em que tocou.
 * Linhas de ensaio (fora do modo Ao vivo) começam desmarcadas quando o dia tem alguma linha ao vivo.
 */
export function buildEcadReport(log: PlayLogEntry[], day: string, project: Project): EcadReport {
  const entries = log.filter((e) => localDay(e.at) === day).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const hasLive = entries.some((e) => e.live)
  const lines = entries.map((e): EcadLine => {
    const current = (e.kind === 'cue' ? project.cues : project.pads).find((x) => x.id === e.refId)
    const title = current?.songTitle.trim() ? current.songTitle : e.title
    const authors = current?.songAuthors.trim() ? current.songAuthors : e.authors
    return { entryId: e.id, at: e.at, kind: e.kind, refId: e.refId, title, authors, live: e.live, checked: e.live || !hasLive }
  })
  return { day, lines }
}

/** Os formulários: só as linhas marcadas, 31 por folha, com a numeração seguindo de uma folha para a outra. */
export function forms(report: EcadReport): EcadForm[] {
  const checked = report.lines.filter((l) => l.checked)
  const out: EcadForm[] = []
  for (let i = 0; i < checked.length; i += ECAD_ROWS_PER_FORM) {
    out.push({ first: i + 1, lines: checked.slice(i, i + ECAD_ROWS_PER_FORM) })
  }
  return out
}

const HEADER_LABELS: [keyof EcadHeader, string][] = [
  ['evento', 'Evento'],
  ['data', 'Data do evento'],
  ['interprete', 'Intérprete'],
  ['local', 'Local'],
  ['cidade', 'Cidade'],
  ['uf', 'UF'],
  ['responsavel', 'Produtor/Responsável pelo evento'],
  ['telefone', 'Telefone'],
]

/** O que ainda falta para o formulário sair completo: campos do cabeçalho primeiro, depois as linhas marcadas. */
export function missing(report: EcadReport, header: EcadHeader): string[] {
  const out: string[] = []
  for (const [key, label] of HEADER_LABELS) {
    if (!header[key].trim()) out.push(`Falta preencher: ${label}`)
  }
  report.lines
    .filter((l) => l.checked)
    .forEach((l, i) => {
      if (!l.title.trim()) out.push(`Sem título: linha ${i + 1}`)
      if (!l.authors.trim()) out.push(`Sem autores: ${l.title.trim() || `linha ${i + 1}`}`)
    })
  return out
}
