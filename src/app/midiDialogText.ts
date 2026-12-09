import { midiLabel, type MidiBinding } from './midiMap'

// Textos da coluna MIDI da janela de Atalhos (funções puras, testadas em tests/midiDialogText.test.ts).

export const LEARNING_TEXT = 'Aperte um botão na controladora…'
export const NO_MIDI_DEVICES = 'Nenhuma controladora MIDI conectada'

/** O que a célula mostra: o pedido (aprendendo), o botão ligado ou "—". */
export function midiCellText(binding: MidiBinding | undefined, learning: boolean): string {
  if (learning) return LEARNING_TEXT
  return binding ? midiLabel(binding) : '—'
}

/** A linha dos aparelhos conectados. */
export function devicesLine(devices: readonly string[]): string {
  return devices.length === 0 ? NO_MIDI_DEVICES : devices.join(', ')
}
