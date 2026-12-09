import type { MidiEvent } from './midiMessage'
import { SHORTCUT_IDS, type ShortcutId } from './keymap'

// O mapa MIDI (funções puras, testadas em tests/midiMap.test.ts): a ligação de cada ação a uma nota ou CC,
// o conflito, o texto e o formato de guardar e ler. Como o mapa de teclas, é preferência desta máquina
// (services/midiPreferences.ts): nunca no evento nem na cópia de segurança. Não guarda o aparelho.

export type MidiBinding = { kind: 'note' | 'cc'; number: number; channel: number }
export type MidiMap = Readonly<Partial<Record<ShortcutId, MidiBinding>>>

/** As ações que a controladora aciona: todas, menos as do passador de slides. */
export type MidiShortcutId = Exclude<ShortcutId, 'remoteGo' | 'remotePrev'>

export const MIDI_SHORTCUT_IDS = SHORTCUT_IDS.filter(
  (id): id is MidiShortcutId => id !== 'remoteGo' && id !== 'remotePrev',
)

export const EMPTY_MIDI_MAP: MidiMap = Object.freeze({})

export const sameBinding = (a: MidiBinding, b: MidiBinding): boolean =>
  a.kind === b.kind && a.number === b.number && a.channel === b.channel

/** Liga a ação à nota ou CC. Quem já tinha essa ligação a perde (`movedFrom`); a ação perde a antiga dela. */
export function assignMidi(map: MidiMap, id: ShortcutId, binding: MidiBinding): { map: MidiMap; movedFrom: ShortcutId | null } {
  const next: Partial<Record<ShortcutId, MidiBinding>> = {}
  let movedFrom: ShortcutId | null = null
  for (const other of MIDI_SHORTCUT_IDS) {
    const current = map[other]
    if (!current || other === id) continue
    if (sameBinding(current, binding)) movedFrom = other
    else next[other] = current
  }
  next[id] = { kind: binding.kind, number: binding.number, channel: binding.channel }
  return { map: next, movedFrom }
}

export function removeMidi(map: MidiMap, id: ShortcutId): MidiMap {
  if (!map[id]) return map
  const next: Partial<Record<ShortcutId, MidiBinding>> = { ...map }
  delete next[id]
  return next
}

/** A ação ligada ao botão apertado, ou `null`. */
export function actionFor(map: MidiMap, event: Pick<MidiEvent, 'kind' | 'number' | 'channel'>): MidiShortcutId | null {
  for (const id of MIDI_SHORTCUT_IDS) {
    const b = map[id]
    if (b && b.kind === event.kind && b.number === event.number && b.channel === event.channel) return id
  }
  return null
}

/** "Nota 36 · canal 10" ou "CC 64 · canal 1". */
export function midiLabel(b: Pick<MidiBinding, 'kind' | 'number' | 'channel'>): string {
  return `${b.kind === 'note' ? 'Nota' : 'CC'} ${b.number} · canal ${b.channel}`
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const inRange = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max

function readBinding(raw: unknown): MidiBinding | null {
  if (!isRecord(raw)) return null
  const { kind, number, channel } = raw
  if (kind !== 'note' && kind !== 'cc') return null
  if (!inRange(number, 0, 127) || !inRange(channel, 1, 16)) return null
  return { kind, number, channel }
}

/** Lê o que está guardado: o que não vale (lixo, canal 0, número 200) é descartado; ligação repetida fica com a primeira ação. */
export function parseMidiMap(raw: unknown): MidiMap {
  if (!isRecord(raw)) return EMPTY_MIDI_MAP
  const map: Partial<Record<ShortcutId, MidiBinding>> = {}
  for (const id of MIDI_SHORTCUT_IDS) {
    // Só chaves próprias: `__proto__` e afins nunca entram.
    if (!Object.hasOwn(raw, id)) continue
    const binding = readBinding(raw[id])
    if (!binding) continue
    if (MIDI_SHORTCUT_IDS.some((o) => map[o] && sameBinding(map[o], binding))) continue
    map[id] = binding
  }
  return map
}

/** O formato de guardar (objeto simples). */
export function serializeMidiMap(map: MidiMap): Record<string, MidiBinding> {
  const out: Record<string, MidiBinding> = {}
  for (const id of MIDI_SHORTCUT_IDS) {
    const b = map[id]
    if (b) out[id] = { kind: b.kind, number: b.number, channel: b.channel }
  }
  return out
}
