import { beforeEach, describe, expect, it } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import { createList, listOf } from '../src/domain/lists'
import { applyFollowMessage, effectiveFollow, sequenceLockText, withEffectiveFollow } from '../src/domain/sequence'
import type { Project, ProjectSettings } from '../src/domain/types'
import { sanitizeProject } from '../src/domain/validation'
import { settingsEdit } from '../src/store/editLabels'
import { useProjectStore } from '../src/store/projectStore'

const state = () => useProjectStore.getState()
function project(): Project {
  const current = state().project
  if (!current) throw new Error('nenhum evento aberto')
  return current
}
const undoLabel = () => state().history.past.at(-1)?.label ?? null

function open(): void {
  state().setLoadedProject(createProject('Formatura'), [])
  state().clearHistory()
}

describe('emenda efetiva', () => {
  const base = createProject('x').settings
  const own = createCue({ autoFollow: false, autoFollowSeconds: 3, smartFollow: false })

  it('com a chave desligada devolve os campos da faixa', () => {
    expect(effectiveFollow(own, base)).toEqual({ autoFollow: false, autoFollowSeconds: 3, smartFollow: false })
  })

  it('com a chave ligada devolve os do roteiro', () => {
    const settings: ProjectSettings = { ...base, sequenceFollow: true, sequenceFollowSeconds: 8, sequenceSmartFollow: false }
    expect(effectiveFollow(own, settings)).toEqual({ autoFollow: true, autoFollowSeconds: 8, smartFollow: false })
    expect(withEffectiveFollow(own, settings)).toMatchObject({ id: own.id, autoFollow: true, autoFollowSeconds: 8, smartFollow: false })
  })

  it('faixa com Repetir fica fora da sequência: devolve os campos dela mesmo com a chave ligada', () => {
    const on: ProjectSettings = { ...base, sequenceFollow: true, sequenceFollowSeconds: 8, sequenceSmartFollow: true }
    const looping = createCue({ loop: true, autoFollow: false, autoFollowSeconds: 3, smartFollow: false })
    expect(effectiveFollow(looping, on)).toEqual({ autoFollow: false, autoFollowSeconds: 3, smartFollow: false })
    expect(withEffectiveFollow(looping, on)).toMatchObject({ autoFollow: false, autoFollowSeconds: 3 })
  })

  it('o hino emenda como as outras, mas nunca usa a troca inteligente', () => {
    const on: ProjectSettings = { ...base, sequenceFollow: true, sequenceFollowSeconds: 8, sequenceSmartFollow: true }
    expect(effectiveFollow(createCue({ tag: 'hino' }), on)).toEqual({ autoFollow: true, autoFollowSeconds: 8, smartFollow: false })
    expect(effectiveFollow(createCue({ tag: 'outro' }), on).smartFollow).toBe(true)
  })

  it('desligada, withEffectiveFollow devolve o mesmo objeto', () => {
    expect(withEffectiveFollow(own, base)).toBe(own)
  })
})

describe('ajustes do roteiro em sequência', () => {
  it('evento sem os campos novos recebe os padrões', () => {
    const raw = JSON.parse(JSON.stringify(createProject('Antigo'))) as Record<string, any>
    delete raw.settings.sequenceFollow
    delete raw.settings.sequenceFollowSeconds
    delete raw.settings.sequenceSmartFollow
    const s = sanitizeProject(raw)?.settings
    expect(s).toMatchObject({ sequenceFollow: false, sequenceFollowSeconds: 6, sequenceSmartFollow: true })
  })

  it('segundos fora do limite são presos a 1–12', () => {
    open()
    state().updateSettings({ sequenceFollowSeconds: 99 })
    expect(project().settings.sequenceFollowSeconds).toBe(12)
    state().updateSettings({ sequenceFollowSeconds: -4 })
    expect(project().settings.sequenceFollowSeconds).toBe(1)
  })

  it('ligar a chave entra no Desfazer com rótulo em pt-BR', () => {
    open()
    state().updateSettings({ sequenceFollow: true })
    expect(undoLabel()).toBe('Ligar o roteiro em sequência')
    state().undo()
    expect(project().settings.sequenceFollow).toBe(false)
  })
})

describe('applyFollowToAll', () => {
  beforeEach(open)

  it('muda todas as faixas, devolve quantas mudaram e um undo volta todas', () => {
    state().addCue({ name: 'A' })
    state().addCue({ name: 'B', autoFollow: true, autoFollowSeconds: 6, smartFollow: true })
    state().addCue({ name: 'C' })
    state().updateSettings({ sequenceFollowSeconds: 4, sequenceSmartFollow: false })
    state().clearHistory()
    expect(state().applyFollowToAll()).toBe(3)
    for (const cue of project().cues) expect(cue).toMatchObject({ autoFollow: true, autoFollowSeconds: 4, smartFollow: false })
    expect(state().history.past).toHaveLength(1)
    expect(undoLabel()).toBe('Emendar todas as faixas')
    state().undo()
    expect(project().cues.map((c) => c.autoFollow)).toEqual([false, true, false])
    expect(project().cues.map((c) => c.autoFollowSeconds)).toEqual([6, 6, 6])
  })

  it('faixa com Repetir não é tocada nem contada', () => {
    state().addCue({ name: 'A' })
    state().addCue({ name: 'Fundo', loop: true })
    expect(state().applyFollowToAll()).toBe(1)
    const [a, fundo] = project().cues
    expect(a.autoFollow).toBe(true)
    expect(fundo).toMatchObject({ loop: true, autoFollow: false })
  })

  it('sem nada a mudar, devolve 0 e não grava passo', () => {
    state().addCue({ name: 'A' })
    expect(state().applyFollowToAll()).toBe(1)
    state().clearHistory()
    expect(state().applyFollowToAll()).toBe(0)
    expect(state().history.past).toHaveLength(0)
  })
})

describe('mensagem de "Emendar todas"', () => {
  it('diz quantas faixas mudaram, ou por que nenhuma mudou', () => {
    expect(applyFollowMessage(1, 5)).toBe('Emenda ligada em 1 faixa')
    expect(applyFollowMessage(3, 5)).toBe('Emenda ligada em 3 faixas')
    expect(applyFollowMessage(0, 5)).toBe('Todas as faixas já emendam com estes ajustes.')
    expect(applyFollowMessage(0, 0)).toBe('O roteiro ainda não tem faixas.')
  })
})

describe('nome do passo dos ajustes do roteiro em sequência', () => {
  const before = createProject('x').settings
  const label = (field: 'sequenceFollow' | 'sequenceSmartFollow', value: boolean) =>
    settingsEdit([field], before, { ...before, [field]: value })?.label
  it('diz a direção da chave, pelo valor depois da edição', () => {
    expect(label('sequenceFollow', true)).toBe('Ligar o roteiro em sequência')
    expect(label('sequenceFollow', false)).toBe('Desligar o roteiro em sequência')
    expect(label('sequenceSmartFollow', true)).toBe('Ligar a troca inteligente do roteiro')
    expect(label('sequenceSmartFollow', false)).toBe('Desligar a troca inteligente do roteiro')
  })
})

describe('sequência por lista', () => {
  function twoLists() {
    const p = createProject('Formatura')
    const entrada = p.lists[0]
    const festa = createList('Festa', { sequenceFollow: true, sequenceFollowSeconds: 4, sequenceSmartFollow: false })
    const a = createCue({ name: 'Hino', listId: entrada.id, autoFollow: false })
    const b = createCue({ name: 'Samba', listId: festa.id, autoFollow: false })
    return { lists: [entrada, festa], a, b, festa }
  }

  it('duas listas: a faixa da Festa (sequência ligada) emenda; a da Entrada (desligada) não', () => {
    const { lists, a, b } = twoLists()
    expect(effectiveFollow(a, listOf({ lists }, a)!).autoFollow).toBe(false)
    expect(effectiveFollow(b, listOf({ lists }, b)!)).toEqual({ autoFollow: true, autoFollowSeconds: 4, smartFollow: false })
    // a lista inteira vale como origem: cada faixa acha a sua
    expect(effectiveFollow(b, lists)).toEqual({ autoFollow: true, autoFollowSeconds: 4, smartFollow: false })
    expect(effectiveFollow(a, lists).autoFollow).toBe(false)
    expect(withEffectiveFollow(b, lists)).toMatchObject({ autoFollow: true, autoFollowSeconds: 4 })
    expect(withEffectiveFollow(a, lists)).toBe(a)
  })

  it('selo e trava de texto seguem a lista', () => {
    const { lists, festa } = twoLists()
    expect(sequenceLockText(festa)).toBe('Pelo roteiro em sequência (4 s)')
    expect(sequenceLockText(lists[0])).toBeNull()
  })
})
