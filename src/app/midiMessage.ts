// Decodifica uma mensagem MIDI curta (status + 2 bytes de dados) que o host repassa.

export type MidiEvent = { kind: 'note' | 'cc'; number: number; channel: number; pressed: boolean; value: number }

const dataOk = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 127

/** Só note-on/off (0x8n/0x9n) e CC (0xBn); o resto dá null. Canal 1-16. */
export function decodeMidi(status: number, data1: number, data2: number): MidiEvent | null {
  if (!Number.isInteger(status) || status < 0x80 || status >= 0xf0) return null
  if (!dataOk(data1) || !dataOk(data2)) return null
  const type = status & 0xf0
  const channel = (status & 0x0f) + 1
  if (type === 0x90) return { kind: 'note', number: data1, channel, pressed: data2 > 0, value: data2 }
  if (type === 0x80) return { kind: 'note', number: data1, channel, pressed: false, value: data2 }
  if (type === 0xb0) return { kind: 'cc', number: data1, channel, pressed: data2 >= 64, value: data2 }
  return null
}
