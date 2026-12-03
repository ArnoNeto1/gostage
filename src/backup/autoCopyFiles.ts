import { BACKUP_EXTENSION } from './format'

// Arquivos da cópia automática (funções puras, testadas em tests/autoCopyFiles.test.ts).
//
// Uma cópia por evento por dia, sobrescrita ao longo do dia:
//   "<nome do evento> (<id curto>) <AAAA-MM-DD>.gostage.zip"
//   ex.: "Formatura São José (3f9a1c2e) 2026-12-03.gostage.zip"
// O id curto (8 caracteres, estável) separa eventos de mesmo nome e sobrevive a renomear o evento.
// Até a 0.4.0 (StageCue) o mesmo nome terminava em .stagecue.zip: a retenção reconhece os dois finais,
// para a cópia antiga do evento sair no tempo dela. Só apaga arquivos que casam EXATAMENTE com um dos
// dois padrões e têm o id do evento copiado.

/** Dias com cópia guardados por evento (os mais recentes). */
export const KEEP_DAYS = 3
/** Limite do nome do evento no arquivo (com folga para o caminho da pasta caber no Windows). */
const MAX_NAME_CHARS = 60

/** Proibidos em nome de arquivo no Windows, mais o ponto ("CON.x" vira o dispositivo CON). */
const FORBIDDEN = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*', '.'])

const isForbidden = (ch: string): boolean => {
  const code = ch.codePointAt(0) ?? 0
  return code < 0x20 || code === 0x7f || FORBIDDEN.has(ch)
}

/** Nome do evento pronto para o arquivo: sem caracteres proibidos no Windows, espaços enxutos, até 60 letras. */
export function safeEventName(name: string): string {
  const cleaned = Array.from(name.normalize('NFC'), (ch) => (isForbidden(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  // Corta por caractere (não por unidade UTF-16): um emoji nunca fica pela metade.
  const cut = Array.from(cleaned).slice(0, MAX_NAME_CHARS).join('').trimEnd()
  return cut || 'Evento'
}

/** FNV-1a de 32 bits, em hexa (8 caracteres). */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Id curto e estável do evento: os 8 primeiros caracteres do id (um UUID: 8 dígitos hexa).
 * Id fora do comum (curto ou com símbolos) vira um resumo de 8 caracteres do id inteiro.
 */
export function shortEventId(eventId: string): string {
  const clean = eventId.toLowerCase().replace(/[^0-9a-z]/g, '')
  return clean.length >= 8 ? clean.slice(0, 8) : fnv1a(eventId)
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** Dia local no formato AAAA-MM-DD. */
export function isoDay(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** "Formatura São José (3f9a1c2e) 2026-12-03.gostage.zip" */
export function autoCopyFileName(eventName: string, eventId: string, date: Date): string {
  return `${safeEventName(eventName)} (${shortEventId(eventId)}) ${isoDay(date)}${BACKUP_EXTENSION}`
}

export interface AutoCopyName {
  eventId: string
  /** AAAA-MM-DD */
  day: string
}

/** Termina em BACKUP_EXTENSION (.gostage.zip) ou no final de até a 0.4.0 (.stagecue.zip), sempre em minúsculas. */
const PATTERN = /^.+ \(([0-9a-z]{8})\) ((\d{4})-(\d{2})-(\d{2}))\.(?:gostage|stagecue)\.zip$/

/**
 * Lê o nome de um arquivo da cópia automática (o de agora ou o da 0.4.0). `null` se não casa EXATAMENTE
 * com o padrão (ou a data não existe).
 */
export function parseAutoCopyName(fileName: string): AutoCopyName | null {
  const match = PATTERN.exec(fileName)
  if (!match) return null
  const [, eventId, day, y, m, d] = match
  const year = Number(y)
  const month = Number(m)
  const date = new Date(year, month - 1, Number(d))
  // 2026-02-30 "casa" com os dígitos, mas não é uma data: não é arquivo nosso.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== Number(d)) return null
  return { eventId, day }
}

/**
 * Cópias antigas a apagar depois de gravar `keptName`: só arquivos deste evento (mesmo id curto)
 * que casam com o padrão (.gostage.zip ou .stagecue.zip). Ficam os `keepDays` dias mais recentes (o de
 * `keptName` sempre fica); outra cópia do mesmo dia com outro nome (o evento foi renomeado, ou é a
 * .stagecue.zip gravada pela 0.4.0) sai, porque a de agora a substitui. Nada mais da pasta é tocado.
 */
export function copiesToRemove(
  fileNames: readonly string[],
  eventId: string,
  keptName: string,
  keepDays: number = KEEP_DAYS,
): string[] {
  const id = shortEventId(eventId)
  const kept = parseAutoCopyName(keptName)
  if (!kept || kept.eventId !== id) return []
  const ours = fileNames.flatMap((name) => {
    const parsed = parseAutoCopyName(name)
    return parsed && parsed.eventId === id && name !== keptName ? [{ name, day: parsed.day }] : []
  })
  const days = [...new Set([kept.day, ...ours.map((file) => file.day)])].sort().reverse()
  const keep = new Set(days.slice(0, Math.max(1, keepDays)))
  keep.add(kept.day)
  return ours.filter((file) => file.day === kept.day || !keep.has(file.day)).map((file) => file.name)
}
