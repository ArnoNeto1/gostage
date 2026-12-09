import { describe, expect, it } from 'vitest'
import { SHORTCUT_IDS } from '../src/app/keymap'
import { MIDI_SHORTCUT_IDS, actionFor, assignMidi, midiLabel, parseMidiMap, removeMidi, serializeMidiMap, type MidiBinding } from '../src/app/midiMap'

const note36: MidiBinding = { kind: 'note', number: 36, channel: 10 }

describe('MIDI_SHORTCUT_IDS', () => {
  it('são todas as ações menos as do passador', () => {
    expect(MIDI_SHORTCUT_IDS).toEqual(SHORTCUT_IDS.filter((id) => id !== 'remoteGo' && id !== 'remotePrev'))
  })
})

describe('assignMidi', () => {
  it('liga a ação e não mexe no resto', () => {
    const { map, movedFrom } = assignMidi({}, 'go', note36)
    expect(map.go).toEqual(note36)
    expect(movedFrom).toBeNull()
  })

  it('a mesma ligação para outra ação sai da antiga (movedFrom)', () => {
    const first = assignMidi({}, 'go', note36).map
    const { map, movedFrom } = assignMidi(first, 'panic', note36)
    expect(movedFrom).toBe('go')
    expect(map.go).toBeUndefined()
    expect(map.panic).toEqual(note36)
  })

  it('religar a mesma ação troca a ligação antiga dela', () => {
    const first = assignMidi({}, 'go', note36).map
    const { map, movedFrom } = assignMidi(first, 'go', { kind: 'cc', number: 64, channel: 1 })
    expect(movedFrom).toBeNull()
    expect(map.go).toEqual({ kind: 'cc', number: 64, channel: 1 })
  })

  it('não muda o mapa recebido', () => {
    const first = Object.freeze({ go: note36 })
    assignMidi(first, 'panic', note36)
    expect(first).toEqual({ go: note36 })
  })
})

describe('removeMidi', () => {
  it('tira a ligação; sem ligação devolve o mesmo mapa', () => {
    const map = assignMidi({}, 'go', note36).map
    expect(removeMidi(map, 'go')).toEqual({})
    expect(removeMidi(map, 'panic')).toBe(map)
  })
})

describe('actionFor', () => {
  const map = assignMidi({}, 'go', note36).map
  it('acha pela nota e pelo canal', () => {
    expect(actionFor(map, { kind: 'note', number: 36, channel: 10 })).toBe('go')
  })
  it('outro canal, número ou tipo não acha', () => {
    expect(actionFor(map, { kind: 'note', number: 36, channel: 1 })).toBeNull()
    expect(actionFor(map, { kind: 'note', number: 37, channel: 10 })).toBeNull()
    expect(actionFor(map, { kind: 'cc', number: 36, channel: 10 })).toBeNull()
  })
})

describe('midiLabel', () => {
  it('dá o texto da ligação', () => {
    expect(midiLabel(note36)).toBe('Nota 36 · canal 10')
    expect(midiLabel({ kind: 'cc', number: 64, channel: 1 })).toBe('CC 64 · canal 1')
  })
})

describe('parseMidiMap', () => {
  it('lê o que foi guardado', () => {
    const map = assignMidi(assignMidi({}, 'go', note36).map, 'duck', { kind: 'cc', number: 64, channel: 1 }).map
    expect(parseMidiMap(serializeMidiMap(map))).toEqual(map)
  })

  it('lixo, canal 0, número 200 e tipo estranho são descartados sem quebrar', () => {
    for (const raw of [null, undefined, 7, 'x', [], { go: 5 }, { go: { kind: 'note', number: 1, channel: 0 } }]) {
      expect(parseMidiMap(raw)).toEqual({})
    }
    expect(parseMidiMap({ go: { kind: 'note', number: 200, channel: 1 } })).toEqual({})
    expect(parseMidiMap({ go: { kind: 'sysex', number: 1, channel: 1 } })).toEqual({})
    expect(parseMidiMap({ go: { kind: 'note', number: 1.5, channel: 1 } })).toEqual({})
  })

  it('ação desconhecida, do passador ou __proto__ não entra', () => {
    const b = { kind: 'note', number: 1, channel: 1 }
    const raw = JSON.parse(`{"__proto__":{"kind":"note","number":1,"channel":1},"remoteGo":{"kind":"note","number":2,"channel":1},"nada":{"kind":"note","number":3,"channel":1},"go":{"kind":"note","number":4,"channel":1}}`)
    const map = parseMidiMap(raw)
    expect(Object.keys(map)).toEqual(['go'])
    expect(({} as Record<string, unknown>).kind).toBeUndefined()
    expect(b).toBeDefined()
  })

  it('ligação repetida em duas ações fica com a primeira', () => {
    const same = { kind: 'note', number: 9, channel: 2 }
    const map = parseMidiMap({ panic: same, go: same })
    expect(map.go).toEqual(same)
    expect(map.panic).toBeUndefined()
  })
})
