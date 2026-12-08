import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowPlan } from '../src/audio/followPlan'
import type { ChannelInfo } from '../src/audio/types'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetMeta, Cue, ProjectSettings } from '../src/domain/types'
import { startSmartFollowSync, transitionSide, useSmartFollow } from '../src/app/smartFollowSync'
import { useRhythmQueue } from '../src/services/rhythmQueue'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'
import { planTransition } from '../src/audio/transition/planTransition'
import { gridRhythm, waveformOf } from './rhythmFixtures'

// Permite fazer o planejador falhar para um lado A específico (identificado pelo regionStart) e trocar a
// velocidade da próxima nos planos que ele faz (`rate`; `null` = a do planejador).
const planner = vi.hoisted(() => ({ failAtRegionStart: null as number | null, rate: null as number | null }))
vi.mock('../src/audio/transition/planTransition', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/audio/transition/planTransition')>()
  return {
    ...original,
    planTransition: vi.fn((...args: Parameters<typeof original.planTransition>) => {
      if (planner.failAtRegionStart !== null && args[0].regionStart === planner.failAtRegionStart) throw new Error('boom')
      const result = original.planTransition(...args)
      return planner.rate === null || !result.plan ? result : { ...result, plan: { ...result.plan, rate: planner.rate } }
    }),
  }
})

const engine = AudioEngine.get()
const DURATION = 120

const meta = (id: string, bpm: number, extra: Partial<AssetMeta> = {}): AssetMeta => ({
  id,
  projectId: 'p',
  name: id,
  mimeType: 'audio/mpeg',
  size: 1,
  duration: DURATION,
  createdAt: 0,
  loudness: null,
  rhythm: gridRhythm({ bpm, beatsPerBar: 4, from: 0.5, to: DURATION - 0.5 }),
  waveform: waveformOf(DURATION, [{ to: DURATION, db: -12 }]),
  ...extra,
})

const channel = (status: ChannelInfo['status'] = 'playing'): ChannelInfo => ({
  id: 'ch-a',
  cueId: 'a',
  name: 'A',
  status,
  loop: false,
  volume: 1,
  startedAt: 0,
  vamp: 'off',
  lowered: null,
})

function setChannels(channels: ChannelInfo[]): void {
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, channels } })
}

function setCues(cues: Cue[]): void {
  const project = useProjectStore.getState().project
  if (!project) throw new Error('sem evento')
  useProjectStore.setState({ project: { ...project, cues } })
}

const smart = (patch: Partial<Cue> = {}): Cue =>
  createCue({ id: 'a', name: 'A', assetId: 'x', autoFollow: true, smartFollow: true, autoFollowSeconds: 8, ...patch })
const next = (patch: Partial<Cue> = {}): Cue => createCue({ id: 'b', name: 'B', assetId: 'y', ...patch })

let setPlan: ReturnType<typeof vi.spyOn>
let stop: () => void

beforeEach(() => {
  setPlan = vi.spyOn(engine, 'setFollowPlan').mockImplementation(() => undefined)
  vi.spyOn(engine, 'readChannelTiming').mockImplementation((_id, out) => {
    Object.assign(out, { position: 20, elapsed: 20, remaining: 100, length: DURATION, regionStart: 0, regionEnd: DURATION })
    return true
  })
  planner.failAtRegionStart = null
  planner.rate = null
  vi.mocked(planTransition).mockClear()
  useRhythmQueue.setState({ unavailable: null })
  useProjectStore.setState({
    project: { ...createProject('Teste'), cues: [smart(), next(), createCue({ id: 'c', assetId: 'y' })] },
    assets: { x: meta('x', 120), y: meta('y', 120) },
    revision: 0,
  })
  useUiStore.setState({ selectedCueId: 'b' })
  setChannels([])
  useSmartFollow.setState({ plans: {} })
  stop = startSmartFollowSync()
})

afterEach(() => {
  stop()
  setChannels([])
  vi.restoreAllMocks()
})

const lastPlan = (): FollowPlan | null => {
  const calls = setPlan.mock.calls
  return calls.length === 0 ? null : (calls[calls.length - 1][1] as FollowPlan | null)
}

describe('smartFollowSync', () => {
  it('A tocando com a opção ligada e B selecionada: entrega o plano ao motor', () => {
    setChannels([channel()])
    expect(setPlan).toHaveBeenCalledTimes(1)
    expect(setPlan.mock.calls[0][0]).toBe('ch-a')
    expect(lastPlan()).toMatchObject({ kind: 'beat', nextCueId: 'b' })
    expect(useSmartFollow.getState().plans['ch-a']).toEqual(lastPlan())
  })

  it('trocar a seleção tira o plano', () => {
    setChannels([channel()])
    useUiStore.setState({ selectedCueId: 'c' })
    expect(lastPlan()).toBeNull()
    expect(setPlan).toHaveBeenCalledTimes(2)
    expect(useSmartFollow.getState().plans['ch-a']).toBeUndefined()
  })

  it('reordenar tira o plano', () => {
    setChannels([channel()])
    setCues([smart(), createCue({ id: 'c', assetId: 'y' }), next()])
    expect(lastPlan()).toBeNull()
  })

  it('desligar a opção tira o plano', () => {
    setChannels([channel()])
    setCues([smart({ smartFollow: false }), next(), createCue({ id: 'c', assetId: 'y' })])
    expect(lastPlan()).toBeNull()
  })

  it('mudar o Trim de A com ela tocando não entrega plano novo', () => {
    setChannels([channel()])
    setCues([smart({ trimIn: 5, trimOut: 100 }), next(), createCue({ id: 'c', assetId: 'y' })])
    expect(setPlan).toHaveBeenCalledTimes(1)
  })

  it('mudar o Trim de B entrega plano novo', () => {
    setChannels([channel()])
    const first = lastPlan()
    setCues([smart(), next({ trimIn: 10 }), createCue({ id: 'c', assetId: 'y' })])
    expect(setPlan).toHaveBeenCalledTimes(2)
    expect(lastPlan()).not.toEqual(first)
  })

  it('canal que acabou sai de plans', () => {
    setChannels([channel()])
    setChannels([channel('ended')])
    expect(useSmartFollow.getState().plans).toEqual({})
  })

  it('no navegador (unavailable) nunca entrega plano; depois de entregue, entrega null', () => {
    useRhythmQueue.setState({ unavailable: 'Disponível no app de Windows' })
    setChannels([channel()])
    expect(setPlan).not.toHaveBeenCalled()
    useRhythmQueue.setState({ unavailable: null })
    expect(lastPlan()).not.toBeNull()
    useRhythmQueue.setState({ unavailable: 'Disponível no app de Windows' })
    expect(lastPlan()).toBeNull()
    expect(useSmartFollow.getState().plans['ch-a']).toBeUndefined()
  })

  it('plano igual não é entregue de novo', () => {
    setChannels([channel()])
    setChannels([channel('fading')])
    setChannels([channel()])
    expect(setPlan).toHaveBeenCalledTimes(1)
  })

  it('plano em que só a velocidade da próxima mudou é entregue de novo', () => {
    setChannels([channel()])
    const first = lastPlan()
    expect(first).toMatchObject({ kind: 'beat' })
    planner.rate = 0.96
    // Recalcula sem mudar mais nada do plano (a faixa C mudou).
    setCues([smart(), next(), createCue({ id: 'c', assetId: 'y', name: 'outro' })])
    expect(setPlan).toHaveBeenCalledTimes(2)
    expect(lastPlan()).toEqual({ ...first, rate: 0.96 })
    expect(useSmartFollow.getState().plans['ch-a']).toBe(lastPlan())
  })

  it('canal ainda sem região medida não recebe plano até o próximo snapshot', () => {
    vi.spyOn(engine, 'readChannelTiming').mockReturnValue(false)
    setChannels([channel('loading')])
    expect(setPlan).not.toHaveBeenCalled()
    // Quando a região fica medida (loading -> playing), o plano chega.
    vi.spyOn(engine, 'readChannelTiming').mockImplementation((_id, out) => {
      Object.assign(out, { regionStart: 0, regionEnd: DURATION })
      return true
    })
    setChannels([channel('playing')])
    expect(setPlan).toHaveBeenCalledTimes(1)
    expect(lastPlan()).toMatchObject({ nextCueId: 'b' })
  })

  it('mexer em settings (fader mestre) não refaz nem reentrega planos', () => {
    setChannels([channel()])
    const plans = useSmartFollow.getState().plans
    const calls = vi.mocked(planTransition).mock.calls.length
    const project = useProjectStore.getState().project!
    useProjectStore.setState({ project: { ...project, settings: { ...project.settings, masterVolume: 0.5 } } })
    expect(vi.mocked(planTransition).mock.calls.length).toBe(calls)
    expect(setPlan).toHaveBeenCalledTimes(1)
    expect(useSmartFollow.getState().plans).toBe(plans)
  })

  describe('chave do roteiro ligada', () => {
    const sequence = (patch: Partial<ProjectSettings>): void => {
      const project = useProjectStore.getState().project!
      useProjectStore.setState({
        project: {
          ...project,
          settings: { ...project.settings, ...patch },
          // As chaves da sequência vivem na lista; o resto (fader mestre) deixa as listas como estão.
          lists: Object.keys(patch).some((k) => k.startsWith('sequence'))
            ? project.lists.map((l, i) => (i === 0 ? { ...l, ...patch } : l))
            : project.lists,
        },
      })
    }

    it('faixa sem troca inteligente própria recebe o plano', () => {
      setCues([smart({ autoFollow: false, smartFollow: false }), next(), createCue({ id: 'c', assetId: 'y' })])
      setChannels([channel()])
      expect(setPlan).not.toHaveBeenCalled()
      sequence({ sequenceFollow: true, sequenceSmartFollow: true, sequenceFollowSeconds: 6 })
      expect(lastPlan()).toMatchObject({ kind: 'beat', nextCueId: 'b' })
    })

    it('troca inteligente do roteiro desligada tira o plano, mesmo com a da faixa ligada', () => {
      setChannels([channel()])
      expect(lastPlan()).toMatchObject({ nextCueId: 'b' })
      sequence({ sequenceFollow: true, sequenceSmartFollow: false })
      expect(lastPlan()).toBeNull()
    })

    it('mudar os segundos do roteiro recalcula; o fader mestre continua não recalculando', () => {
      sequence({ sequenceFollow: true, sequenceSmartFollow: true, sequenceFollowSeconds: 6 })
      setChannels([channel()])
      const calls = vi.mocked(planTransition).mock.calls.length
      sequence({ masterVolume: 0.4 })
      expect(vi.mocked(planTransition).mock.calls.length).toBe(calls)
      sequence({ sequenceFollowSeconds: 10 })
      expect(vi.mocked(planTransition).mock.calls.length).toBeGreaterThan(calls)
      expect(vi.mocked(planTransition).mock.calls.at(-1)![2]).toBe(10)
    })
  })

  it('só volume/nível do canal mudou: não recalcula', () => {
    setChannels([channel()])
    const plans = useSmartFollow.getState().plans
    const calls = vi.mocked(planTransition).mock.calls.length
    setChannels([{ ...channel(), volume: 0.3 }])
    expect(vi.mocked(planTransition).mock.calls.length).toBe(calls)
    expect(useSmartFollow.getState().plans).toBe(plans)
    // mudança real ainda entrega
    useUiStore.setState({ selectedCueId: 'c' })
    expect(lastPlan()).toBeNull()
  })

  it('recalculo sem mudança de plano mantém o mesmo objeto de plans', () => {
    setChannels([channel()])
    const plans = useSmartFollow.getState().plans
    const first = plans['ch-a']
    // Muda o projeto de forma que não altera o plano (cue C).
    setCues([smart(), next(), createCue({ id: 'c', assetId: 'y', name: 'outro' })])
    expect(useSmartFollow.getState().plans).toBe(plans)
    expect(useSmartFollow.getState().plans['ch-a']).toBe(first)
  })

  it('canal com Repetir ligado fica sem plano; desligar traz o plano de volta', () => {
    setChannels([channel()])
    expect(lastPlan()).not.toBeNull()
    setChannels([{ ...channel(), loop: true }])
    expect(lastPlan()).toBeNull()
    expect(useSmartFollow.getState().plans['ch-a']).toBeUndefined()
    setChannels([{ ...channel(), loop: false }])
    expect(lastPlan()).toMatchObject({ nextCueId: 'b' })
    expect(useSmartFollow.getState().plans['ch-a']).toBeDefined()
  })

  it('planejador que lança: não propaga, canal fica sem plano e o outro recebe o seu', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(engine, 'readChannelTiming').mockImplementation((id, out) => {
      Object.assign(out, { regionStart: id === 'ch-bad' ? 7 : 0, regionEnd: DURATION })
      return true
    })
    planner.failAtRegionStart = 7
    expect(() => setChannels([channel(), { ...channel(), id: 'ch-bad' }])).not.toThrow()
    const plans = useSmartFollow.getState().plans
    expect(plans['ch-a']).toBeDefined()
    expect(plans['ch-bad']).toBeUndefined()
    expect(setPlan.mock.calls.some((c: unknown[]) => c[0] === 'ch-a' && c[1] !== null)).toBe(true)
    expect(setPlan.mock.calls.some((c: unknown[]) => c[0] === 'ch-bad')).toBe(false)
    expect(error).toHaveBeenCalledTimes(1)
  })

  it('planejador que passa a lançar depois de entregue: entrega null', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    setChannels([channel()])
    expect(lastPlan()).not.toBeNull()
    planner.failAtRegionStart = 0
    useUiStore.setState({ selectedCueId: 'c' })
    useUiStore.setState({ selectedCueId: 'b' })
    expect(lastPlan()).toBeNull()
    expect(useSmartFollow.getState().plans['ch-a']).toBeUndefined()
  })

  it('hino e loop ficam sem plano', () => {
    setCues([smart({ tag: 'hino' }), next(), createCue({ id: 'c', assetId: 'y' })])
    setChannels([channel()])
    expect(setPlan).not.toHaveBeenCalled()
  })
})

describe('transitionSide', () => {
  it('usa os trims da faixa', () => {
    const m = meta('x', 120)
    expect(transitionSide(createCue({ id: 'a' }), m)).toMatchObject({ regionStart: 0, regionEnd: DURATION, trimmedIn: false, trimmedOut: false })
    expect(transitionSide(createCue({ id: 'a', trimIn: 3, trimOut: 90 }), m)).toMatchObject({
      regionStart: 3,
      regionEnd: 90,
      trimmedIn: true,
      trimmedOut: true,
    })
  })
})
