import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { StepRunner } from '../src/app/stepRunner'
import { AudioEngine } from '../src/audio/AudioEngine'
import { rowMedia } from '../src/audio/mediaSource'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'
import { fake, L, music, step, type Fake } from './fakeStepDeps'

// Linha de vídeo cujo arquivo não está neste computador (backup aberto em outro notebook): o TOCAR, o
// Tocar juntas e a emenda pulam ela com aviso, como numa música sem áudio. O show não trava nela.

const MISSING = '"V": o vídeo não está neste computador e foi pulado'
const video = (id: string, name: string, extra: Partial<Cue> = {}): Cue =>
  createCue({ id, name, assetId: null, video: { file: `${id}.mp4`, duration: 30 }, ...extra })

describe('TOCAR numa linha de vídeo que falta', () => {
  let f: Fake
  let runner: StepRunner
  /** Os vídeos que o motor tem (os outros faltam). */
  let present: Set<string>

  beforeEach(() => {
    f = fake()
    present = new Set()
    f.media = (cue) => rowMedia(cue, { hasSource: (key) => key.startsWith('video:') ? present.has(key) : true })
    runner = new StepRunner(f)
  })

  it('aviso, nada toca e a seleção anda', () => {
    f.list = [video('v', 'V'), music('b', 'B')]
    f.selected = 'v'
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.played).toEqual([])
    expect(f.notices).toEqual([['warning', MISSING, 'v']])
    expect(f.selected).toBe('b')
  })

  it('o vídeo que está neste computador toca', () => {
    present.add('video:v.mp4')
    f.list = [video('v', 'V'), music('b', 'B')]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.played).toEqual([['v', false]])
    expect(f.selected).toBe('b')
  })

  it('Tocar juntas: o vídeo que falta é pulado e as outras tocam', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), video('v', 'V'), music('a', 'A'), music('z', 'Z')]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.notices).toEqual([['warning', MISSING, 'v']])
    expect(f.played).toEqual([['a', false]])
    expect(f.selected).toBe('z')
  })

  it('Esperar acima do vídeo que falta: a cadeia não para nele', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    try {
      f.now = () => performance.now()
      f.list = [music('a', 'A'), step('w', { kind: 'wait', seconds: 2, from: 'start' }), video('v', 'V'), music('b', 'B')]
      // O TOCAR automático do fim da Esperar dispara a próxima da lista (como o controlador).
      f.autoFire = (listId) => runner.fireLine(listId, f.list.findIndex((c) => c.id === f.selected))
      f.selected = 'a'
      runner.fireLine(L, 0)
      expect(f.selected).toBe('v')
      vi.advanceTimersByTime(2000)
      expect(f.notices).toContainEqual(['warning', MISSING, 'v'])
      expect(f.selected).toBe('b')
    } finally {
      runner.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Emendar na próxima numa linha de vídeo que falta', () => {
  const engine = AudioEngine.get()
  let played: string[] = []

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['performance', 'Date'] })
  })
  afterAll(() => {
    vi.useRealTimers()
  })
  beforeEach(() => {
    vi.advanceTimersByTime(10_000)
    played = []
    vi.spyOn(engine, 'playCue').mockImplementation((cue: Cue) => {
      played.push(cue.name)
      return `ch-${cue.id}`
    })
    vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
    vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
    const cues = [
      createCue({ id: 'a', name: 'A', assetId: 'x', autoFollow: true }),
      video('v', 'V', { autoFollow: true }),
      createCue({ id: 'c', name: 'C', assetId: 'x', autoFollow: true }),
    ]
    useProjectStore.setState({ project: { ...createProject('Teste'), cues }, revision: 0 })
    useUiStore.setState({ selectedCueId: 'v' })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('pula com aviso e a seleção anda (a emenda não trava)', () => {
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan: null })).toBe(false)
    expect(played).toEqual([])
    expect(engine.notice).toHaveBeenCalledWith('warning', 'cue', MISSING, 'v')
    expect(useUiStore.getState().selectedCueId).toBe('c')
  })

  it('com plano alinhado também pula (não entra na troca alinhada)', () => {
    const plan = { kind: 'beat', exitAt: 50, crossfade: 3, startAt: 2, preroll: 0, rate: 1, nextCueId: 'v' } as const
    expect(controller.followNext('a', 'ch-a', { crossfade: 3, plan })).toBe(false)
    expect(played).toEqual([])
    expect(useUiStore.getState().selectedCueId).toBe('c')
  })
})
