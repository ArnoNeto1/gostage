import { beforeEach, describe, expect, it } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import { effectiveFollow, withEffectiveFollow } from '../src/domain/sequence'
import type { Project, ProjectSettings } from '../src/domain/types'
import { sanitizeProject } from '../src/domain/validation'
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
    expect(undoLabel()).toBe('Tocar o roteiro em sequência')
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

  it('sem nada a mudar, devolve 0 e não grava passo', () => {
    state().addCue({ name: 'A' })
    expect(state().applyFollowToAll()).toBe(1)
    state().clearHistory()
    expect(state().applyFollowToAll()).toBe(0)
    expect(state().history.past).toHaveLength(0)
  })
})
