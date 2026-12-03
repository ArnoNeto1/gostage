import { beforeEach, describe, expect, it } from 'vitest'
import { createProject } from '../src/domain/defaults'
import { arrayMove, useProjectStore } from '../src/store/projectStore'

const state = () => useProjectStore.getState()
const cueNames = () => state().project?.cues.map((c) => c.name)

beforeEach(() => {
  useProjectStore.setState({
    project: createProject('Teste'),
    assets: {},
    revision: 0,
    saveStatus: 'saved',
    status: 'ready',
  })
})

describe('arrayMove', () => {
  it('move como o dnd-kit e ignora índices inválidos', () => {
    expect(arrayMove(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(arrayMove(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
    expect(arrayMove(['a', 'b'], 0, 5)).toEqual(['a', 'b'])
  })
})

describe('cues', () => {
  it('addCue adiciona no fim, marca pendente e incrementa a revisão', () => {
    state().addCue({ name: 'Entrada' })
    state().addCue({ name: 'Hino' })
    expect(cueNames()).toEqual(['Entrada', 'Hino'])
    expect(state().revision).toBe(2)
    expect(state().saveStatus).toBe('pending')
  })

  it('addCue respeita a posição pedida', () => {
    state().addCue({ name: 'A' })
    state().addCue({ name: 'C' })
    state().addCue({ name: 'B' }, 1)
    expect(cueNames()).toEqual(['A', 'B', 'C'])
  })

  it('updateCue normaliza os valores e nunca troca o id', () => {
    const cue = state().addCue({ name: 'Fundo' })
    if (!cue) throw new Error('cue não criada')
    state().updateCue(cue.id, { volume: 9, id: 'outro-id', loop: true })
    const updated = state().project?.cues[0]
    expect(updated).toMatchObject({ id: cue.id, volume: 1.5, loop: true })
  })

  it('moveCue reordena; movimento inválido não gera revisão', () => {
    state().addCue({ name: 'A' })
    state().addCue({ name: 'B' })
    state().addCue({ name: 'C' })
    state().moveCue(2, 0)
    expect(cueNames()).toEqual(['C', 'A', 'B'])
    const revision = state().revision
    state().moveCue(0, 0)
    state().moveCue(0, 99)
    expect(state().revision).toBe(revision)
  })

  it('removeCue e duplicateCue', () => {
    const a = state().addCue({ name: 'A' })
    state().addCue({ name: 'B' })
    if (!a) throw new Error('cue não criada')
    const copy = state().duplicateCue(a.id)
    expect(cueNames()).toEqual(['A', 'A (cópia)', 'B'])
    expect(copy?.id).not.toBe(a.id)
    state().removeCue(a.id)
    expect(cueNames()).toEqual(['A (cópia)', 'B'])
  })
})

describe('pads', () => {
  it('setPad cria e depois atualiza o mesmo slot sem duplicar', () => {
    const first = state().setPad('A', 0, { name: 'Aplausos', assetId: 'x' })
    const second = state().setPad('A', 0, { name: 'Aplausos 2' })
    expect(state().project?.pads).toHaveLength(1)
    expect(second?.id).toBe(first?.id)
    expect(state().project?.pads[0]).toMatchObject({ name: 'Aplausos 2', assetId: 'x', bank: 'A', slot: 0 })
  })

  it('setPad recusa slot fora do banco (0–11)', () => {
    expect(state().setPad('B', 12, {})).toBeNull()
    expect(state().setPad('B', -1, {})).toBeNull()
    expect(state().project?.pads).toHaveLength(0)
  })

  it('updatePad não move o pad de lugar', () => {
    const pad = state().setPad('B', 3, { name: 'Sino' })
    if (!pad) throw new Error('pad não criado')
    state().updatePad(pad.id, { mode: 'toggle', slot: 9, bank: 'A' })
    expect(state().project?.pads[0]).toMatchObject({ mode: 'toggle', slot: 3, bank: 'B' })
  })
})

describe('settings e projeto fechado', () => {
  it('updateSettings normaliza', () => {
    state().updateSettings({ duckLevel: 5, fadeAllDuration: 3 })
    expect(state().project?.settings.duckLevel).toBe(1)
    expect(state().project?.settings.fadeAllDuration).toBe(3)
  })

  it('sem evento aberto, edições são ignoradas', () => {
    useProjectStore.setState({ project: null })
    expect(state().addCue({ name: 'X' })).toBeNull()
    state().updateSettings({ duckLevel: 0.5 })
    expect(state().project).toBeNull()
    expect(state().revision).toBe(0)
  })
})
