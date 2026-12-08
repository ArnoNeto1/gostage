import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import { DEFAULT_SETTINGS, createPad, createProject } from '../src/domain/defaults'
import type { Project } from '../src/domain/types'
import { connectEngineToStores } from '../src/store/engineBridge'
import { EMPTY_HISTORY, GROUP_WINDOW_MS, HISTORY_LIMIT, contentOf, recordEdit } from '../src/store/history'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const state = () => useProjectStore.getState()
function project(): Project {
  const current = state().project
  if (!current) throw new Error('nenhum evento aberto')
  return current
}
const names = () => project().cues.map((c) => c.name)
const undoLabel = () => state().history.past.at(-1)?.label ?? null
const redoLabel = () => state().history.future.at(-1)?.label ?? null
const toast = () => useUiStore.getState().toasts[0]?.message

function open(p: Project = createProject('Formatura')): void {
  state().setLoadedProject(p, [])
}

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
  open()
  useUiStore.setState({ toasts: [] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Desfazer e Refazer: a pilha', () => {
  it('desfaz e refaz a exclusão de uma faixa (a mesma faixa volta), com o nome do passo', () => {
    addCue('Entrada')
    later()
    const hino = addCue('Hino')
    later()
    state().removeCue(hino)
    expect(names()).toEqual(['Entrada'])
    expect(undoLabel()).toBe('Excluir faixa “Hino”')

    expect(state().undo()).toBe('Excluir faixa “Hino”')
    expect(names()).toEqual(['Entrada', 'Hino'])
    expect(project().cues[1].id).toBe(hino)
    expect(redoLabel()).toBe('Excluir faixa “Hino”')

    expect(state().redo()).toBe('Excluir faixa “Hino”')
    expect(names()).toEqual(['Entrada'])
    expect(undoLabel()).toBe('Excluir faixa “Hino”')
  })

  it('desfaz na ordem inversa; edição nova apaga o que havia para refazer', () => {
    addCue('A')
    later()
    addCue('B')
    later()
    state().moveCue(1, 0)
    expect(names()).toEqual(['B', 'A'])
    expect(undoLabel()).toBe('Mover faixa “B”')

    state().undo()
    expect(names()).toEqual(['A', 'B'])
    state().undo()
    expect(names()).toEqual(['A'])
    expect(redoLabel()).toBe('Adicionar faixa “B”')

    state().renameProject('Formatura 2026')
    expect(state().history.future).toEqual([])
    expect(state().redo()).toBeNull()
    expect(names()).toEqual(['A'])
  })

  it('desfazer e refazer são edições: a revisão sobe e o autosave grava', () => {
    addCue('A')
    useProjectStore.setState({ saveStatus: 'saved' })
    const revision = state().revision
    state().undo()
    expect(state().revision).toBe(revision + 1)
    expect(state().saveStatus).toBe('pending')
  })

  it('sem passo, desfazer e refazer não fazem nada', () => {
    const revision = state().revision
    expect(state().undo()).toBeNull()
    expect(state().redo()).toBeNull()
    expect(state().revision).toBe(revision)
  })

  it('desfazer "Esvaziar efeito" devolve o efeito com o mesmo áudio', () => {
    const pad = state().setPad('A', 1, { name: 'Sino', assetId: 'som-sino' })
    later()
    state().removePad(pad?.id ?? '')
    expect(project().pads).toEqual([])
    expect(undoLabel()).toBe('Esvaziar efeito A2')
    state().undo()
    expect(project().pads).toEqual([expect.objectContaining({ id: pad?.id, name: 'Sino', assetId: 'som-sino', slot: 1 })])
  })
})

describe('agrupamento das edições seguidas', () => {
  it('digitar um nome vira um passo só (rótulo com o nome de antes)', () => {
    const id = addCue('Entrada')
    later()
    for (const name of ['Entrada d', 'Entrada do', 'Entrada dos']) {
      state().updateCue(id, { name })
      vi.advanceTimersByTime(300)
    }
    expect(state().history.past).toHaveLength(2)
    expect(undoLabel()).toBe('Renomear faixa “Entrada”')
    state().undo()
    expect(names()).toEqual(['Entrada'])
  })

  it('arrastar um slider vira um passo só; depois de 1 s parado, a próxima mudança é outro passo', () => {
    const id = addCue('Fundo')
    later()
    for (const volume of [0.9, 0.8, 0.7]) {
      state().updateCue(id, { volume })
      vi.advanceTimersByTime(200)
    }
    expect(state().history.past).toHaveLength(2)
    later()
    state().updateCue(id, { volume: 0.5 })
    expect(state().history.past).toHaveLength(3)

    state().undo()
    expect(project().cues[0].volume).toBe(0.7)
    state().undo()
    expect(project().cues[0].volume).toBe(1)
  })

  it('toques seguidos de seta numa alça (Começo ou Fim) viram um passo só; cada alça é um passo', () => {
    const id = addCue('Entrada')
    const pad = state().setPad('A', 0, { name: 'Sino', assetId: 'som-sino' })
    later()
    for (const trimIn of [0.1, 0.2, 0.3, 0.4]) {
      state().updateCue(id, { trimIn })
      vi.advanceTimersByTime(150)
    }
    state().updateCue(id, { trimOut: 90 })
    vi.advanceTimersByTime(150)
    state().updateCue(id, { trimOut: 89.9 })
    later()
    for (const trimOut of [2.5, 2.4]) {
      state().updatePad(pad?.id ?? '', { trimOut })
      vi.advanceTimersByTime(150)
    }
    expect(state().history.past.map((s) => s.label)).toEqual([
      'Adicionar faixa “Entrada”',
      'Criar efeito A1',
      'Editar faixa “Entrada”',
      'Editar faixa “Entrada”',
      'Editar efeito A1',
    ])
    state().undo()
    state().undo()
    expect(project().cues[0]).toMatchObject({ trimIn: 0.4, trimOut: null })
    state().undo()
    expect(project().cues[0].trimIn).toBe(0)
  })

  it('campos diferentes e cliques (etiqueta, Repetir...) não se juntam', () => {
    const id = addCue('Hino')
    later()
    state().updateCue(id, { volume: 0.5 })
    vi.advanceTimersByTime(100)
    state().updateCue(id, { fadeIn: 1 })
    vi.advanceTimersByTime(100)
    state().updateCue(id, { tag: 'hino' })
    vi.advanceTimersByTime(100)
    state().updateCue(id, { tag: 'entrada' })
    expect(state().history.past).toHaveLength(5)
  })

  it('o nome do evento e os ajustes também se agrupam', () => {
    for (const name of ['F', 'Fo', 'For']) {
      state().renameProject(name)
      vi.advanceTimersByTime(200)
    }
    for (const duckLevel of [0.2, 0.25, 0.3]) {
      state().updateSettings({ duckLevel })
      vi.advanceTimersByTime(200)
    }
    expect(state().history.past.map((s) => s.label)).toEqual(['Renomear o evento', 'Ajustes do evento'])
  })

  it('mudança que não muda nada não vira passo nem revisão', () => {
    const id = addCue('Hino')
    const revision = state().revision
    state().updateCue(id, { tag: project().cues[0].tag, volume: 1 })
    state().updateSettings({ duckLevel: DEFAULT_SETTINGS.duckLevel })
    state().renameProject(project().name)
    expect(state().revision).toBe(revision)
    expect(state().history.past).toHaveLength(1)
  })

  it('função pura: mesmo alvo/campo com menos de 1 s entre si junta; 1 s ou mais, não', () => {
    const before = contentOf(createProject('X'))
    const edit = { label: 'Editar faixa “A”', key: 'faixa:a:volume' }
    let history = recordEdit(EMPTY_HISTORY, before, edit, 0)
    history = recordEdit(history, before, edit, 999)
    expect(history.past).toHaveLength(1)
    history = recordEdit(history, before, edit, 999 + GROUP_WINDOW_MS)
    expect(history.past).toHaveLength(2)
    history = recordEdit(history, before, { label: 'Excluir faixa “A”' }, 999 + GROUP_WINDOW_MS + 10)
    history = recordEdit(history, before, { label: 'Excluir faixa “B”' }, 999 + GROUP_WINDOW_MS + 20)
    expect(history.past).toHaveLength(4)
  })
})

describe('limite e troca de evento', () => {
  it(`guarda só os ${HISTORY_LIMIT} passos mais recentes`, () => {
    for (let i = 1; i <= 60; i++) {
      state().renameProject(`Nome ${i}`)
      later()
    }
    expect(state().history.past).toHaveLength(HISTORY_LIMIT)
    let undone = 0
    while (state().undo() !== null) undone++
    expect(undone).toBe(HISTORY_LIMIT)
    expect(project().name).toBe('Nome 10')
  })

  it('abrir outro evento zera o histórico; fechar também', () => {
    addCue('A')
    later()
    addCue('B')
    state().undo()
    expect(state().history.past).toHaveLength(1)
    expect(state().history.future).toHaveLength(1)

    open(createProject('Outro evento'))
    expect(state().history).toEqual(EMPTY_HISTORY)
    expect(state().undo()).toBeNull()

    addCue('C')
    state().closeProject()
    expect(state().history).toEqual(EMPTY_HISTORY)
  })

  it('clearHistory esquece tudo (a demonstração chega pronta)', () => {
    addCue('A')
    state().clearHistory()
    expect(state().history).toEqual(EMPTY_HISTORY)
    expect(names()).toEqual(['A'])
  })
})

describe('volume Geral fica fora', () => {
  it('mexer no volume Geral não vira passo', () => {
    state().updateSettings({ masterVolume: 0.5 })
    expect(project().settings.masterVolume).toBe(0.5)
    expect(state().history.past).toHaveLength(0)
  })

  it('desfazer e refazer nunca mexem no volume Geral', () => {
    state().updateSettings({ duckLevel: 0.3 })
    later()
    state().updateSettings({ masterVolume: 0.4 })
    expect(undoLabel()).toBe('Ajustes do evento')

    state().undo()
    expect(project().settings.duckLevel).toBe(DEFAULT_SETTINGS.duckLevel)
    expect(project().settings.masterVolume).toBe(0.4)

    state().updateSettings({ masterVolume: 0.7 })
    state().redo()
    expect(project().settings.duckLevel).toBe(0.3)
    expect(project().settings.masterVolume).toBe(0.7)
  })
})

describe('listas no Desfazer', () => {
  it('o passo guarda as listas: desfazer "Nova lista" a tira; refazer a devolve', () => {
    expect(contentOf(project()).lists).toBe(project().lists)
    state().addList('Festa')
    expect(project().lists).toHaveLength(2)
    expect(state().undo()).toBe('Nova lista “Festa”')
    expect(project().lists).toHaveLength(1)
    state().redo()
    expect(project().lists.map((l) => l.name)).toEqual(['Roteiro', 'Festa'])
  })
})

describe('nomes dos passos', () => {
  it('faixas, efeitos, evento e ajustes', () => {
    const labels: string[] = []
    const step = (edit: () => void): void => {
      edit()
      labels.push(undoLabel() ?? '')
      later()
    }
    const id = addCue('Entrada')
    step(() => state().updateCue(id, { fadeIn: 2 }))
    step(() => state().duplicateCue(id))
    step(() => state().addCue({ name: '' }))
    step(() => state().addCue({ name: 'Uma faixa com um nome comprido demais para caber na dica' }))
    const pad = state().setPad('A', 0, { name: 'Aplausos', assetId: 'x' })
    labels.push(undoLabel() ?? '')
    later()
    step(() => state().setPad('A', 0, { assetId: 'y' }))
    step(() => state().updatePad(pad?.id ?? '', { name: 'Palmas' }))
    step(() => state().updatePad(pad?.id ?? '', { mode: 'toggle' }))
    step(() => state().renameProject('Formatura 2026'))
    step(() => state().updateSettings({ levelMusic: false }))
    expect(labels).toEqual([
      'Editar faixa “Entrada”',
      'Duplicar faixa “Entrada”',
      'Adicionar faixa sem nome',
      // Nome longo é cortado (40 caracteres com as reticências).
      'Adicionar faixa “Uma faixa com um nome comprido demais p…”',
      'Criar efeito A1',
      'Trocar o áudio do efeito A1',
      'Renomear efeito A1',
      'Editar efeito A1',
      'Renomear o evento',
      'Ajustes do evento',
    ])
  })
})

describe('botões e atalhos (controlador)', () => {
  it('Desfazer e Refazer avisam o que foi feito', () => {
    addCue('Hino')
    expect(controller.undoEdit()).toBe(true)
    expect(names()).toEqual([])
    expect(toast()).toBe('Desfeito: Adicionar faixa “Hino”')
    expect(controller.redoEdit()).toBe(true)
    expect(names()).toEqual(['Hino'])
    expect(toast()).toBe('Refeito: Adicionar faixa “Hino”')
    // Desfazer de novo: o aviso volta para o alto (não fica escondido embaixo do "Refeito").
    controller.undoEdit()
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'Desfeito: Adicionar faixa “Hino”',
      'Refeito: Adicionar faixa “Hino”',
    ])
  })

  it('Ctrl+Z e Ctrl+Y chegam a Desfazer e Refazer', () => {
    addCue('Hino')
    controller.dispatchKeyAction('undo')
    expect(names()).toEqual([])
    controller.dispatchKeyAction('redo')
    expect(names()).toEqual(['Hino'])
  })

  it('sem passo, nada acontece e nada é avisado', () => {
    expect(controller.undoEdit()).toBe(false)
    expect(controller.redoEdit()).toBe(false)
    expect(useUiStore.getState().toasts).toEqual([])
  })
})

describe('ponte do motor', () => {
  it('desfazer "Esvaziar efeito" prepara o áudio de novo; o efeito que some para de tocar', () => {
    const engine = AudioEngine.get()
    engine.registry.clear()
    const prepare = vi.spyOn(engine, 'preparePads')
    const release = vi.spyOn(engine, 'releasePad')
    const event = createProject('Efeitos')
    const sino = createPad('A', 1, { name: 'Sino', assetId: 'som-sino' })
    event.pads.push(sino)
    open(event)
    engine.registry.markPadAsset('som-sino') // abrir o evento já preparou o áudio
    const stop = connectEngineToStores()
    try {
      expect(prepare).not.toHaveBeenCalled()

      state().removePad(sino.id)
      expect(release).toHaveBeenCalledWith(sino.id)
      expect(engine.registry.isPadAsset('som-sino')).toBe(false)

      state().undo()
      expect(prepare).toHaveBeenCalledWith(['som-sino'])
      expect(engine.registry.isPadAsset('som-sino')).toBe(true)

      release.mockClear()
      state().redo()
      expect(release).toHaveBeenCalledWith(sino.id)
    } finally {
      stop()
      engine.registry.clear()
    }
  })

  it('desfazer "Trocar o áudio do efeito" prepara de novo o áudio antigo', () => {
    const engine = AudioEngine.get()
    engine.registry.clear()
    const prepare = vi.spyOn(engine, 'preparePads')
    const event = createProject('Efeitos')
    event.pads.push(createPad('B', 0, { name: 'Gongo', assetId: 'gongo-1' }))
    open(event)
    engine.registry.markPadAsset('gongo-1')
    const stop = connectEngineToStores()
    try {
      engine.registry.markPadAsset('gongo-2') // importar o arquivo novo já o prepara
      state().setPad('B', 0, { assetId: 'gongo-2' })
      expect(undoLabel()).toBe('Trocar o áudio do efeito B1')
      expect(prepare).not.toHaveBeenCalled()
      expect(engine.registry.isPadAsset('gongo-1')).toBe(false)

      state().undo()
      expect(prepare).toHaveBeenCalledWith(['gongo-1'])
      expect(engine.registry.isPadAsset('gongo-2')).toBe(false)
    } finally {
      stop()
      engine.registry.clear()
    }
  })

  it('desfazer o volume de um efeito vale já para o som que está tocando', () => {
    const engine = AudioEngine.get()
    const volume = vi.spyOn(engine, 'setPadVolume')
    const event = createProject('Efeitos')
    const fundo = createPad('A', 2, { name: 'Fundo', assetId: 'som-fundo', volume: 1 })
    event.pads.push(fundo)
    open(event)
    const stop = connectEngineToStores()
    try {
      state().updatePad(fundo.id, { volume: 0.4 })
      expect(volume).toHaveBeenLastCalledWith(fundo.id, 0.4)
      state().undo()
      expect(volume).toHaveBeenLastCalledWith(fundo.id, 1)
      state().redo()
      expect(volume).toHaveBeenLastCalledWith(fundo.id, 0.4)

      volume.mockClear()
      state().updatePad(fundo.id, { name: 'Fundo musical' })
      expect(volume).not.toHaveBeenCalled() // só o nome mudou
    } finally {
      stop()
      engine.registry.clear()
    }
  })
})
