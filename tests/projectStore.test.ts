import { beforeEach, describe, expect, it } from 'vitest'
import { createProject } from '../src/domain/defaults'
import { createStepCue } from '../src/domain/steps'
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

describe('listas', () => {
  it('evento novo tem a lista "Roteiro" e as faixas novas vão para ela', () => {
    expect(state().project?.lists.map((l) => l.name)).toEqual(['Roteiro'])
    expect(state().addCue({ name: 'A' })?.listId).toBe(state().project?.lists[0].id)
  })

  it('duplicateCue mantém a lista da faixa', () => {
    const festa = state().addList('Festa')!
    const f = state().addCue({ name: 'F', listId: festa.id })!
    expect(state().duplicateCue(f.id)?.listId).toBe(festa.id)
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

describe('trocar o áudio zera o corte do arquivo anterior', () => {
  const pad = () => state().project?.pads[0]
  const cue = () => state().project?.cues[0]

  it('efeito: o arquivo novo toca inteiro (Começo 0, Fim no fim); Desfazer devolve áudio e corte', () => {
    state().setPad('A', 0, { name: 'Sino', assetId: 'sino-1', trimIn: 0.5, trimOut: 2.5 })
    state().setPad('A', 0, { assetId: 'sino-2' })
    expect(pad()).toMatchObject({ name: 'Sino', assetId: 'sino-2', trimIn: 0, trimOut: null })
    expect(state().undo()).toBe('Trocar o áudio do efeito A1')
    expect(pad()).toMatchObject({ assetId: 'sino-1', trimIn: 0.5, trimOut: 2.5 })
    state().redo()
    expect(pad()).toMatchObject({ assetId: 'sino-2', trimIn: 0, trimOut: null })
  })

  it('faixa: o mesmo, pelo updateCue (botão de trocar o arquivo no editor)', () => {
    const added = state().addCue({ name: 'Hino', assetId: 'hino-1', trimIn: 12, trimOut: 180 })
    if (!added) throw new Error('faixa não criada')
    state().updateCue(added.id, { assetId: 'hino-2' })
    expect(cue()).toMatchObject({ assetId: 'hino-2', trimIn: 0, trimOut: null })
    state().undo()
    expect(cue()).toMatchObject({ assetId: 'hino-1', trimIn: 12, trimOut: 180 })
  })

  it('updatePad também; o corte que vem junto com o áudio novo vale', () => {
    const created = state().setPad('B', 2, { name: 'Gongo', assetId: 'gongo-1', trimIn: 1, trimOut: 3 })
    if (!created) throw new Error('efeito não criado')
    state().updatePad(created.id, { assetId: 'gongo-2', trimIn: 0.2 })
    expect(pad()).toMatchObject({ assetId: 'gongo-2', trimIn: 0.2, trimOut: null })
    state().updatePad(created.id, { assetId: 'gongo-3', trimIn: 0.4, trimOut: 1.4 })
    expect(pad()).toMatchObject({ assetId: 'gongo-3', trimIn: 0.4, trimOut: 1.4 })
  })

  it('o mesmo áudio, outra edição ou item sem áudio (ficou sem o arquivo ao importar): o corte fica', () => {
    state().setPad('A', 0, { name: 'Sino', assetId: 'sino-1', trimIn: 0.5, trimOut: 2.5 })
    state().setPad('A', 0, { assetId: 'sino-1', name: 'Sino 2' })
    state().setPad('A', 0, { volume: 0.5 })
    expect(pad()).toMatchObject({ assetId: 'sino-1', trimIn: 0.5, trimOut: 2.5 })
    // Escolher o arquivo de novo depois de uma importação que não o trouxe recupera o corte.
    state().setPad('A', 1, { name: 'Palmas', assetId: null, trimIn: 1, trimOut: 4 })
    state().setPad('A', 1, { assetId: 'palmas' })
    expect(state().project?.pads.find((p) => p.slot === 1)).toMatchObject({ assetId: 'palmas', trimIn: 1, trimOut: 4 })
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

describe('passos no roteiro', () => {
  const past = () => state().history.past

  it('adicionar passo entra no Desfazer como passo', () => {
    state().addCue({ name: 'A' })
    state().addCue(createStepCue('volume'), 1)
    expect(cueNames()).toEqual(['A', 'Volume'])
    expect(past().at(-1)?.label).toBe('Adicionar passo “Volume”')
    state().undo()
    expect(cueNames()).toEqual(['A'])
  })

  it('duplicar passo mantém o nome', () => {
    const wait = state().addCue(createStepCue('wait'))!
    const copy = state().duplicateCue(wait.id)!
    expect(copy.name).toBe('Esperar')
    expect(copy.step).toEqual(wait.step)
    expect(past().at(-1)?.label).toBe('Duplicar passo “Esperar”')
  })

  it('Emendar todas pula os passos', () => {
    state().addCue({ name: 'Faixa' })
    const stepCue = state().addCue(createStepCue('volume'))!
    expect(state().applyFollowToAll()).toBe(1)
    const saved = state().project!.cues.find((c) => c.id === stepCue.id)!
    expect(saved.autoFollow).toBe(false)
    expect(saved.step).toEqual(stepCue.step)
  })

  it('editar o passo: "Editar passo “Volume”", e o slider vira um passo só', () => {
    const cue = state().addCue(createStepCue('volume'))!
    const before = past().length
    state().updateCue(cue.id, { step: { kind: 'volume', target: null, level: 0.5, seconds: 3, stopAtZero: true } })
    state().updateCue(cue.id, { step: { kind: 'volume', target: null, level: 0.6, seconds: 3, stopAtZero: true } })
    expect(past()).toHaveLength(before + 1)
    expect(past().at(-1)?.label).toBe('Editar passo “Volume”')
  })

  it('remover e mover passo dizem passo', () => {
    state().addCue({ name: 'A' })
    const s = state().addCue(createStepCue('wait'))!
    state().moveCue(1, 0)
    expect(past().at(-1)?.label).toBe('Mover passo “Esperar”')
    state().removeCue(s.id)
    expect(past().at(-1)?.label).toBe('Excluir passo “Esperar”')
  })
})
