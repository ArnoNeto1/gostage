const pad2 = (n: number): string => String(n).padStart(2, '0')

/** Relógio de parede no formato HH:MM:SS (24h). */
export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

/**
 * Formata segundos como `m:ss` (ou `h:mm:ss` acima de 1h).
 * Com `tenths`, acrescenta décimos (`m:ss.d`). Negativo, NaN ou Infinity viram 0.
 */
export function formatDuration(seconds: number, opts: { tenths?: boolean } = {}): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  const tenthsTotal = Math.floor(total * 10 + 1e-6)
  const wholeSeconds = Math.floor(tenthsTotal / 10)
  const h = Math.floor(wholeSeconds / 3600)
  const m = Math.floor((wholeSeconds % 3600) / 60)
  const s = wholeSeconds % 60
  const base = h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`
  return opts.tenths ? `${base}.${tenthsTotal % 10}` : base
}

/**
 * Converte texto de tempo em segundos. Aceita `ss`, `ss.d`, `m:ss`, `m:ss.d` e `h:mm:ss`,
 * com vírgula ou ponto decimal. Retorna `null` se o texto for inválido.
 */
export function parseTime(input: string): number | null {
  const text = input.trim().replace(',', '.')
  if (text === '') return null
  const parts = text.split(':')
  if (parts.length > 3) return null

  const secondsPart = parts[parts.length - 1]
  if (!/^\d+(\.\d+)?$/.test(secondsPart)) return null
  const seconds = Number(secondsPart)

  const upper = parts.slice(0, -1)
  if (!upper.every((p) => /^\d+$/.test(p))) return null
  const numbers = upper.map(Number)

  if (numbers.length >= 1 && seconds >= 60) return null
  if (numbers.length === 2 && numbers[1] >= 60) return null

  if (numbers.length === 0) return seconds
  if (numbers.length === 1) return numbers[0] * 60 + seconds
  return numbers[0] * 3600 + numbers[1] * 60 + seconds
}
