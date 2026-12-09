import { beforeEach, describe, expect, it } from 'vitest'
import { LEARNING_TEXT, NO_MIDI_DEVICES, devicesLine, midiCellText } from '../src/app/midiDialogText'
import { assignMidi } from '../src/app/midiMap'
import { useMidiStore } from '../src/store/midiStore'

const note = { kind: 'note', number: 36, channel: 10 } as const

describe('texto da célula MIDI', () => {
  it('ligada mostra o botão; sem ligação mostra o traço', () => {
    expect(midiCellText(note, false)).toBe('Nota 36 · canal 10')
    expect(midiCellText(undefined, false)).toBe('—')
  })
  it('aprendendo mostra o pedido, com ou sem ligação', () => {
    expect(midiCellText(note, true)).toBe(LEARNING_TEXT)
    expect(midiCellText(undefined, true)).toBe('Aperte um botão na controladora…')
  })
  it('aparelhos: nome(s) ou o aviso de nenhum', () => {
    expect(devicesLine([])).toBe(NO_MIDI_DEVICES)
    expect(NO_MIDI_DEVICES).toBe('Nenhuma controladora MIDI conectada')
    expect(devicesLine(['Pad A', 'Pad B'])).toBe('Pad A, Pad B')
  })
})

describe('aprender na store', () => {
  beforeEach(() => useMidiStore.setState({ map: assignMidi({}, 'go', note).map, learning: null }))
  it('começar e cancelar deixam o mapa como estava', () => {
    const before = useMidiStore.getState().map
    useMidiStore.getState().startLearning('go')
    expect(useMidiStore.getState().learning).toBe('go')
    useMidiStore.getState().cancelLearning()
    expect(useMidiStore.getState().learning).toBeNull()
    expect(useMidiStore.getState().map).toBe(before)
  })
})
