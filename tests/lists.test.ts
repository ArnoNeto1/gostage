import { beforeEach, describe, expect, it } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import {
  DEFAULT_LIST_ID,
  MAX_LISTS,
  createList,
  cuesOf,
  firstListId,
  listOf,
  nextListName,
  normalizeList,
} from '../src/domain/lists'
import type { CueList, Project } from '../src/domain/types'
import { sanitizeProject } from '../src/domain/validation'
import { useProjectStore } from '../src/store/projectStore'

const state = () => useProjectStore.getState()
function project(): Project {
  const current = state().project
  if (!current) throw new Error('nenhum evento aberto')
  return current
}
const names = (listId?: string) => (listId ? cuesOf(project(), listId) : project().cues).map((c) => c.name)
const list = (id: string): CueList => {
  const found = project().lists.find((l) => l.id === id)
  if (!found) throw new Error(`lista ${id} não existe`)
  return found
}
const named = (name: string, from: Partial<CueList> = {}): CueList => createList(name, from)

beforeEach(() => {
  state().setLoadedProject(createProject('Formatura'), [])
})

describe('listas nos dados', () => {
  it('evento novo nasce com uma lista "Roteiro" (principal) e faixa nova vai para ela', () => {
    const p = createProject('Novo')
    expect(p.lists).toHaveLength(1)
    expect(p.lists[0]).toMatchObject({ id: DEFAULT_LIST_ID, name: 'Roteiro', loop: false })
    expect(createCue().listId).toBe(DEFAULT_LIST_ID)
    expect(firstListId(p)).toBe(DEFAULT_LIST_ID)
  })

  it('evento sem lists: uma lista "Roteiro" (principal) com a sequência do evento; toda faixa ganha listId principal; a ordem fica igual', () => {
    const p = sanitizeProject({
      id: 'p1',
      name: 'Antigo',
      settings: { sequenceFollow: true, sequenceFollowSeconds: 4, sequenceSmartFollow: false },
      cues: [
        { id: 'c1', name: 'A' },
        { id: 'c2', name: 'B' },
        { id: 'c3', name: 'C' },
      ],
    })
    expect(p?.lists).toEqual([
      { id: DEFAULT_LIST_ID, name: 'Roteiro', sequenceFollow: true, sequenceFollowSeconds: 4, sequenceSmartFollow: false, loop: false },
    ])
    expect(p?.cues.map((c) => [c.id, c.listId])).toEqual([
      ['c1', DEFAULT_LIST_ID],
      ['c2', DEFAULT_LIST_ID],
      ['c3', DEFAULT_LIST_ID],
    ])
  })

  it('faixa com listId desconhecido vai para a primeira lista; mais de 20 listas cortam em 20; nome vazio vira "Lista N"', () => {
    const lists = Array.from({ length: 25 }, (_, i) => ({ id: `l${i}`, name: i === 1 ? '   ' : `Parte ${i}` }))
    const p = sanitizeProject({
      id: 'p1',
      lists: [...lists, { id: 'l0', name: 'Repetida' }],
      cues: [
        { id: 'c1', name: 'A', listId: 'l2' },
        { id: 'c2', name: 'B', listId: 'nao-existe' },
        { id: 'c3', name: 'C' },
      ],
    })
    expect(p?.lists).toHaveLength(MAX_LISTS)
    expect(p?.lists.map((l) => l.id)).toEqual(lists.slice(0, MAX_LISTS).map((l) => l.id))
    expect(p?.lists[1].name).toBe('Lista 2')
    expect(p?.cues.map((c) => c.listId)).toEqual(['l2', 'l0', 'l0'])
  })

  it('lista com valores estranhos: nome até 40 caracteres, segundos entre 1 e 12, chaves só com booleano', () => {
    const p = sanitizeProject({
      id: 'p1',
      lists: [{ id: 'x', name: 'N'.repeat(60), sequenceFollow: 'sim', sequenceFollowSeconds: 99, sequenceSmartFollow: 0, loop: true }],
    })
    expect(p?.lists[0]).toEqual({
      id: 'x',
      name: 'N'.repeat(40),
      sequenceFollow: false,
      sequenceFollowSeconds: 12,
      sequenceSmartFollow: true,
      loop: true,
    })
  })

  it('lista guardada sem id ganha um id fixo pela posição: abrir de novo dá o mesmo, e as faixas seguem nela', () => {
    const raw = { id: 'p1', lists: [{ id: 'a', name: 'A' }, { name: 'Sem id' }] }
    const first = sanitizeProject(raw)
    expect(first?.lists[1].id).toBe('lista-1')
    expect(sanitizeProject(raw)?.lists[1].id).toBe('lista-1')
    const saved = structuredClone({ ...first, cues: [{ id: 'c1', name: 'X', listId: 'lista-1' }] })
    const reopened = sanitizeProject(saved)
    expect(reopened?.lists.map((l) => l.id)).toEqual(['a', 'lista-1'])
    expect(reopened?.cues[0].listId).toBe('lista-1')
  })

  it('arquivo com listas: os ajustes de sequência do evento passam a espelhar a primeira lista', () => {
    const p = sanitizeProject({
      id: 'p1',
      settings: { sequenceFollow: false, sequenceFollowSeconds: 6, sequenceSmartFollow: true },
      lists: [
        { id: 'a', name: 'A', sequenceFollow: true, sequenceFollowSeconds: 3, sequenceSmartFollow: false },
        { id: 'b', name: 'B' },
      ],
    })
    expect(p?.settings).toMatchObject({ sequenceFollow: true, sequenceFollowSeconds: 3, sequenceSmartFollow: false })
  })

  it('lists vazia ou inválida vira a lista "Roteiro"', () => {
    expect(sanitizeProject({ id: 'p1', lists: [] })?.lists.map((l) => l.name)).toEqual(['Roteiro'])
    expect(sanitizeProject({ id: 'p1', lists: [null, 3] })?.lists.map((l) => l.id)).toEqual([DEFAULT_LIST_ID])
  })

  it('nextListName usa o menor N livre: [Roteiro, Lista 3] → "Lista 2"', () => {
    expect(nextListName([named('Roteiro'), named('Lista 3')])).toBe('Lista 2')
    expect(nextListName([named('Roteiro'), named('Lista 2'), named('Lista 3')])).toBe('Lista 4')
    expect(nextListName([named('Roteiro')])).toBe('Lista 2')
    expect(normalizeList({ ...named('x'), name: '  ' }, [named('Roteiro')]).name).toBe('Lista 2')
  })

  it('cuesOf devolve só as faixas da lista, na ordem do array; listOf acha a lista da faixa', () => {
    const festa = named('Festa')
    const p: Project = {
      ...createProject('X'),
      lists: [named('Roteiro', { id: DEFAULT_LIST_ID }), festa],
      cues: [
        createCue({ name: 'A' }),
        createCue({ name: 'F1', listId: festa.id }),
        createCue({ name: 'B' }),
        createCue({ name: 'F2', listId: festa.id }),
      ],
    }
    expect(cuesOf(p, festa.id).map((c) => c.name)).toEqual(['F1', 'F2'])
    expect(cuesOf(p, DEFAULT_LIST_ID).map((c) => c.name)).toEqual(['A', 'B'])
    expect(listOf(p, p.cues[1])).toBe(festa)
    expect(listOf(p, createCue({ listId: 'sumiu' }))?.id).toBe(DEFAULT_LIST_ID)
  })
})

describe('listas no editor (com Desfazer)', () => {
  it('addList cria "Lista 2", "Lista 3"… até 20; rótulo "Nova lista"', () => {
    const second = state().addList()
    expect(second?.name).toBe('Lista 2')
    expect(state().history.past.at(-1)?.label).toBe('Nova lista “Lista 2”')
    for (let i = 2; i < MAX_LISTS; i++) state().addList()
    expect(project().lists).toHaveLength(MAX_LISTS)
    expect(state().addList()).toBeNull()
    expect(project().lists).toHaveLength(MAX_LISTS)
  })

  it('renameList e moveList entram no Desfazer', () => {
    const festa = state().addList('Festa')!
    state().renameList(festa.id, 'Baile')
    expect(list(festa.id).name).toBe('Baile')
    expect(state().history.past.at(-1)?.label).toBe('Renomear a lista “Festa”')
    state().moveList(festa.id, -1)
    expect(project().lists.map((l) => l.name)).toEqual(['Baile', 'Roteiro'])
    expect(state().history.past.at(-1)?.label).toBe('Mover a lista “Baile”')
    const revision = state().revision
    state().moveList(festa.id, -1)
    expect(state().revision).toBe(revision)
    state().undo()
    expect(project().lists.map((l) => l.name)).toEqual(['Roteiro', 'Baile'])
  })

  it('removeList tira a lista e as faixas dela, num passo de Desfazer; undo devolve tudo na mesma ordem; a última lista não sai', () => {
    const festa = state().addList('Festa')!
    state().addCue({ name: 'A' })
    state().addCue({ name: 'F1', listId: festa.id })
    state().addCue({ name: 'B' })
    state().addCue({ name: 'F2', listId: festa.id })
    const before = project()
    const steps = state().history.past.length
    expect(state().removeList(festa.id)).toBe(true)
    expect(project().lists.map((l) => l.id)).toEqual([DEFAULT_LIST_ID])
    expect(names()).toEqual(['A', 'B'])
    expect(state().history.past).toHaveLength(steps + 1)
    expect(state().history.past.at(-1)?.label).toBe('Excluir a lista “Festa”')
    state().undo()
    expect(project().lists).toEqual(before.lists)
    expect(project().cues).toEqual(before.cues)
    expect(state().removeList(DEFAULT_LIST_ID)).toBe(true)
    expect(state().removeList(festa.id)).toBe(false)
    expect(project().lists.map((l) => l.id)).toEqual([festa.id])
  })

  it('removeList da primeira lista: os ajustes espelham a nova primeira; desfazer devolve os ajustes', () => {
    const festa = state().addList('Festa')!
    state().updateList(DEFAULT_LIST_ID, { sequenceFollow: true, sequenceFollowSeconds: 3 })
    state().updateList(festa.id, { sequenceFollow: false, sequenceFollowSeconds: 10, sequenceSmartFollow: false })
    const before = project().settings
    expect(state().removeList(DEFAULT_LIST_ID)).toBe(true)
    expect(project().settings).toMatchObject({ sequenceFollow: false, sequenceFollowSeconds: 10, sequenceSmartFollow: false })
    state().undo()
    expect(project().settings).toEqual(before)
    expect(project().lists.map((l) => l.id)).toEqual([DEFAULT_LIST_ID, festa.id])
  })

  it('updateCue não troca a lista (só moveCueToList move)', () => {
    const festa = state().addList('Festa')!
    const a = state().addCue({ name: 'A' })!
    const revision = state().revision
    state().updateCue(a.id, { listId: festa.id })
    expect(project().cues[0].listId).toBe(DEFAULT_LIST_ID)
    expect(state().revision).toBe(revision)
    state().updateCue(a.id, { listId: festa.id, name: 'B' })
    expect(project().cues[0]).toMatchObject({ name: 'B', listId: DEFAULT_LIST_ID })
  })

  it('updateList na primeira lista espelha sequence* em settings; em outra lista, não', () => {
    const festa = state().addList('Festa')!
    state().updateList(DEFAULT_LIST_ID, { sequenceFollow: true, sequenceFollowSeconds: 3, sequenceSmartFollow: false })
    expect(project().settings).toMatchObject({ sequenceFollow: true, sequenceFollowSeconds: 3, sequenceSmartFollow: false })
    state().updateList(festa.id, { sequenceFollow: false, sequenceFollowSeconds: 9, loop: true })
    expect(list(festa.id)).toMatchObject({ sequenceFollowSeconds: 9, loop: true })
    expect(project().settings).toMatchObject({ sequenceFollow: true, sequenceFollowSeconds: 3 })
    // A Festa vira a primeira: o evento passa a espelhar a sequência dela.
    state().moveList(festa.id, -1)
    expect(project().settings).toMatchObject({ sequenceFollow: false, sequenceFollowSeconds: 9, sequenceSmartFollow: true })
  })

  it('updateList: rótulos da sequência por lista; mudança sem efeito não vira passo', () => {
    const festa = state().addList('Festa')!
    state().updateList(festa.id, { sequenceFollow: true })
    expect(state().history.past.at(-1)?.label).toBe('Ligar a sequência da lista “Festa”')
    state().updateList(festa.id, { loop: true })
    expect(state().history.past.at(-1)?.label).toBe('Ligar o recomeçar da lista “Festa”')
    const revision = state().revision
    state().updateList(festa.id, { loop: true, id: 'outro' })
    expect(state().revision).toBe(revision)
    expect(list(festa.id).loop).toBe(true)
  })

  it('moveCueToList põe a faixa no fim da lista destino (ordem dentro da lista)', () => {
    const festa = state().addList('Festa')!
    const a = state().addCue({ name: 'A' })!
    state().addCue({ name: 'F1', listId: festa.id })
    state().addCue({ name: 'B' })
    state().addCue({ name: 'F2', listId: festa.id })
    state().addCue({ name: 'C' })
    state().moveCueToList(a.id, festa.id)
    expect(names(festa.id)).toEqual(['F1', 'F2', 'A'])
    expect(names(DEFAULT_LIST_ID)).toEqual(['B', 'C'])
    expect(state().history.past.at(-1)?.label).toBe('Mover “A” para a lista “Festa”')
    const revision = state().revision
    state().moveCueToList(a.id, festa.id)
    state().moveCueToList(a.id, 'nao-existe')
    expect(state().revision).toBe(revision)
  })

  it('addCue sem lista vai para a primeira; lista desconhecida também', () => {
    const festa = state().addList('Festa')!
    state().moveList(festa.id, -1)
    expect(state().addCue({ name: 'X' })?.listId).toBe(festa.id)
    expect(state().addCue({ name: 'Y', listId: 'nao-existe' })?.listId).toBe(festa.id)
  })

  it('applyFollowToAll(listId) só mexe nas faixas da lista, com a sequência dela', () => {
    const festa = state().addList('Festa')!
    state().updateList(festa.id, { sequenceFollowSeconds: 4, sequenceSmartFollow: false })
    const a = state().addCue({ name: 'A' })!
    const f = state().addCue({ name: 'F', listId: festa.id })!
    expect(state().applyFollowToAll(festa.id)).toBe(1)
    const cue = (id: string) => project().cues.find((c) => c.id === id)!
    expect(cue(f.id)).toMatchObject({ autoFollow: true, autoFollowSeconds: 4, smartFollow: false })
    expect(cue(a.id).autoFollow).toBe(false)
    expect(state().applyFollowToAll(festa.id)).toBe(0)
  })

  it('Desfazer devolve as listas junto com as faixas', () => {
    const festa = state().addList('Festa')!
    state().addCue({ name: 'F', listId: festa.id })
    state().undo()
    state().undo()
    expect(project().lists.map((l) => l.id)).toEqual([DEFAULT_LIST_ID])
    state().redo()
    expect(project().lists.map((l) => l.name)).toEqual(['Roteiro', 'Festa'])
  })
})
