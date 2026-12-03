import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const engine = AudioEngine.get()
const selected = () => useUiStore.getState().selectedCueId

function loadCues(cues: Cue[]): void {
  useProjectStore.setState({ project: { ...createProject('Teste'), cues }, revision: 0 })
}

let played: string[] = []
let engineAccepts = true

// Relógio falso ligado uma vez só: precisa ser monotônico entre os testes (como o de verdade).
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['performance', 'Date'] })
})

afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.advanceTimersByTime(10_000) // sai da janela anti-toque-duplo do teste anterior
  played = []
  engineAccepts = true
  vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
    if (!engineAccepts) return null
    played.push(cue.name)
    return `ch-${cue.id}`
  })
  vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
  vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
  loadCues([
    createCue({ id: 'a', name: 'A', assetId: 'x' }),
    createCue({ id: 'b', name: 'B', assetId: 'x' }),
    createCue({ id: 'c', name: 'C', assetId: 'x' }),
  ])
  useUiStore.setState({ selectedCueId: 'a', mode: 'live' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GO', () => {
  it('dispara a cue selecionada e avança para a próxima', () => {
    expect(controller.go()).toBe(true)
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })

  it('toque duplo em menos de 400 ms dispara UMA cue — não pula a seguinte', () => {
    controller.go()
    vi.advanceTimersByTime(120)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
    vi.advanceTimersByTime(400)
    controller.go()
    expect(played).toEqual(['A', 'B'])
    expect(selected()).toBe('c')
  })

  it('cue sem áudio é pulada com aviso (o evento não trava nela)', () => {
    loadCues([createCue({ id: 'a', name: 'A' }), createCue({ id: 'b', name: 'B', assetId: 'x' })])
    useUiStore.setState({ selectedCueId: 'a' })
    expect(controller.go()).toBe(false)
    expect(played).toEqual([])
    expect(engine.notice).toHaveBeenCalledOnce()
    expect(selected()).toBe('b')
  })

  it('depois da última cue a seleção vai para o fim do roteiro e o GO para de disparar', () => {
    useUiStore.setState({ selectedCueId: 'c' })
    controller.go()
    expect(played).toEqual(['C'])
    expect(selected()).toBeNull()
    vi.advanceTimersByTime(500)
    expect(controller.go()).toBe(false)
    expect(played).toEqual(['C'])
  })

  it('se o motor não disparar (ex.: áudio desligado), a seleção não avança', () => {
    engineAccepts = false
    expect(controller.go()).toBe(false)
    expect(selected()).toBe('a')
  })
})

describe('Emendar na próxima', () => {
  it('perto do fim, a seguinte entra sozinha em transição cruzada e a seleção avança', () => {
    useUiStore.setState({ selectedCueId: 'b' }) // depois do TOCAR em A, a próxima é B
    expect(controller.followNext('a', 'ch-a', 5)).toBe(true)
    expect(played).toEqual(['B'])
    expect(engine.playCue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { from: 'ch-a', crossfade: 5 })
    expect(selected()).toBe('c')
  })

  it('não emenda se o operador mudou a próxima, nem depois da última faixa', () => {
    useUiStore.setState({ selectedCueId: 'c' })
    expect(controller.followNext('a', 'ch-a', 5)).toBe(false)
    useUiStore.setState({ selectedCueId: null })
    expect(controller.followNext('c', 'ch-c', 5)).toBe(false)
    expect(played).toEqual([])
  })

  it('TOCAR apertado junto com a emenda não pula duas faixas', () => {
    controller.go()
    expect(controller.followNext('a', 'ch-a', 5)).toBe(false)
    expect(played).toEqual(['A'])
    expect(selected()).toBe('b')
  })
})

describe('pads pelo teclado', () => {
  it('a tecla dispara o pad daquele slot no banco à mostra', () => {
    const triggered: string[] = []
    vi.spyOn(engine, 'triggerPad').mockImplementation((pad) => {
      triggered.push(pad.name)
      return true
    })
    useProjectStore.getState().setPad('A', 0, { name: 'Aplausos A', assetId: 'x' })
    useProjectStore.getState().setPad('B', 0, { name: 'Sino B', assetId: 'y' })
    useProjectStore.getState().setPad('A', 1, { name: 'Sem áudio' })

    useUiStore.setState({ padBank: 'A' })
    controller.dispatchKeyAction('pad:0')
    useUiStore.setState({ padBank: 'B' })
    controller.dispatchKeyAction('pad:0')
    controller.dispatchKeyAction('pad:5') // slot vazio: nada
    useUiStore.setState({ padBank: 'A' })
    controller.dispatchKeyAction('pad:1') // pad sem áudio: nada

    expect(triggered).toEqual(['Aplausos A', 'Sino B'])
  })

  it('as outras teclas chegam às ações certas', () => {
    controller.dispatchKeyAction('go')
    expect(played).toEqual(['A'])
    controller.dispatchKeyAction('selectPrev')
    expect(selected()).toBe('a')
  })

  it('Ctrl+P abre o Imprimir roteiro (também no ao vivo); com outra janela ou editor aberto, só é engolido', () => {
    useUiStore.setState({ dialog: null, editingCueId: null, editingPadId: null })
    controller.dispatchKeyAction('print')
    expect(useUiStore.getState().dialog).toBe('print')

    useUiStore.setState({ dialog: 'shortcuts' })
    controller.dispatchKeyAction('print')
    expect(useUiStore.getState().dialog).toBe('shortcuts')

    useUiStore.setState({ dialog: null, editingCueId: 'a' })
    expect(controller.openPrintSheet()).toBe(false)
    expect(useUiStore.getState().dialog).toBeNull()
    useUiStore.setState({ editingCueId: null })
  })
})

describe('seleção', () => {
  it('setas andam pela lista sem passar das pontas', () => {
    controller.selectRelative(1)
    expect(selected()).toBe('b')
    controller.selectRelative(1)
    controller.selectRelative(1)
    expect(selected()).toBe('c')
    controller.selectRelative(-1)
    expect(selected()).toBe('b')
  })

  it('a partir do fim do roteiro, seta para cima volta para a última cue', () => {
    useUiStore.setState({ selectedCueId: null })
    controller.selectRelative(-1)
    expect(selected()).toBe('c')
  })

  it('sincronização: abrir evento seleciona a 1ª cue; apagar a selecionada passa para a que ocupou o lugar', () => {
    const stop = controller.startSelectionSync()
    try {
      loadCues([createCue({ id: 'p', name: 'P', assetId: 'x' }), createCue({ id: 'q', name: 'Q', assetId: 'x' })])
      expect(selected()).toBe('p')
      useProjectStore.getState().removeCue('p')
      expect(selected()).toBe('q')
      useProjectStore.getState().removeCue('q')
      expect(selected()).toBeNull()
    } finally {
      stop()
    }
  })
})
