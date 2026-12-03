import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createProject } from '../src/domain/defaults'
import type { Project } from '../src/domain/types'
import { connectEngineToStores } from '../src/store/engineBridge'
import { GROUP_WINDOW_MS } from '../src/store/history'
import { useProjectStore } from '../src/store/projectStore'

// Equalizador no Desfazer/Refazer (cada controle arrastado é um passo) e na ponte do motor (o que
// muda no editor vale já para o que está tocando).

const state = () => useProjectStore.getState()
function project(): Project {
  const current = state().project
  if (!current) throw new Error('nenhum evento aberto')
  return current
}
const labels = () => state().history.past.map((step) => step.label)
const FLAT = { low: 0, mid: 0, high: 0 }

function addCue(name: string): string {
  const cue = state().addCue({ name })
  if (!cue) throw new Error('faixa não criada')
  return cue.id
}

/** O relógio anda além da janela de agrupamento: a próxima edição é um passo próprio. */
const later = (): void => {
  vi.advanceTimersByTime(GROUP_WINDOW_MS + 500)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 3, 10, 0, 0))
  state().setLoadedProject(createProject('Formatura'), [])
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('equalizador no Desfazer/Refazer', () => {
  it('arrastar uma faixa vira um passo só; cada faixa (Graves, Médios) é um passo; Zerar é um passo próprio', () => {
    const id = addCue('Hino')
    later()
    const eq = () => project().cues[0].eq
    for (const low of [0.5, 1, 1.5, 2]) {
      state().updateCue(id, { eq: { ...eq(), low } })
      vi.advanceTimersByTime(150)
    }
    for (const mid of [-0.5, -1]) {
      state().updateCue(id, { eq: { ...eq(), mid } })
      vi.advanceTimersByTime(150)
    }
    state().updateCue(id, { eq: FLAT }) // Zerar: duas faixas de uma vez
    expect(labels()).toEqual(['Adicionar faixa “Hino”', 'Editar faixa “Hino”', 'Editar faixa “Hino”', 'Editar faixa “Hino”'])
    state().undo()
    expect(eq()).toEqual({ low: 2, mid: -1, high: 0 })
    state().undo()
    expect(eq()).toEqual({ low: 2, mid: 0, high: 0 })
    state().undo()
    expect(eq()).toEqual(FLAT)
  })

  it('equalizador do Geral: arrastar vira um passo "Ajustes do evento"; desfazer e refazer mexem nele', () => {
    for (const high of [1, 2, 3]) {
      state().updateSettings({ masterEq: { ...project().settings.masterEq, high } })
      vi.advanceTimersByTime(200)
    }
    expect(labels()).toEqual(['Ajustes do evento'])
    state().undo()
    expect(project().settings.masterEq).toEqual(FLAT)
    state().redo()
    expect(project().settings.masterEq).toEqual({ low: 0, mid: 0, high: 3 })
  })

  it('os mesmos ganhos num objeto novo (slider que manda o mesmo valor, Zerar já zerado) não viram passo nem revisão', () => {
    const id = addCue('Hino')
    const revision = state().revision
    state().updateCue(id, { eq: { ...FLAT } })
    state().updateSettings({ masterEq: { ...FLAT } })
    expect(state().revision).toBe(revision)
    expect(labels()).toEqual(['Adicionar faixa “Hino”'])
  })

  it('editar outro campo da faixa não mexe no equalizador dela', () => {
    const id = addCue('Hino')
    state().updateCue(id, { eq: { low: 4, mid: 0, high: -2 } })
    const before = project().cues[0].eq
    later()
    state().updateCue(id, { name: 'Hino Nacional', volume: 0.8 })
    expect(project().cues[0].eq).toBe(before)
  })
})

describe('ponte do motor: equalizador da faixa', () => {
  it('mexer no editor, desfazer e refazer vale já para o que está tocando da faixa', () => {
    const engine = AudioEngine.get()
    const setEq = vi.spyOn(engine, 'setCueEq')
    const event = createProject('Show')
    const hino = createCue({ name: 'Hino', assetId: 'som-hino' })
    event.cues.push(hino)
    state().setLoadedProject(event, [])
    const stop = connectEngineToStores()
    try {
      state().updateCue(hino.id, { eq: { low: 3, mid: 0, high: 0 } })
      expect(setEq).toHaveBeenLastCalledWith(hino.id, { low: 3, mid: 0, high: 0 })
      state().undo()
      expect(setEq).toHaveBeenLastCalledWith(hino.id, FLAT)
      state().redo()
      expect(setEq).toHaveBeenLastCalledWith(hino.id, { low: 3, mid: 0, high: 0 })

      setEq.mockClear()
      state().updateCue(hino.id, { name: 'Hino Nacional' })
      state().addCue({ name: 'Valsa' })
      expect(setEq).not.toHaveBeenCalled() // o equalizador não mudou
    } finally {
      stop()
      engine.registry.clear()
    }
  })
})
