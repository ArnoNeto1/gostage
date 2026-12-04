import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import type { FollowPlan } from '../src/audio/followPlan'
import type { ChannelInfo } from '../src/audio/types'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetMeta, Cue } from '../src/domain/types'
import { startSmartFollowSync, transitionSide, useSmartFollow } from '../src/app/smartFollowSync'
import { useRhythmQueue } from '../src/services/rhythmQueue'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'
import { gridRhythm, waveformOf } from './rhythmFixtures'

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
  useRhythmQueue.setState({ unavailable: null })
  useProjectStore.setState({
    project: { ...createProject('Teste'), cues: [smart(), next(), createCue({ id: 'c', assetId: 'y' })] },
    assets: { x: meta('x', 120), y: meta('y', 120) },
    revision: 0,
  })
  useUiStore.setState({ selectedCueId: 'b', mode: 'live' })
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

  it('canal ainda sem região medida não recebe plano até o próximo snapshot', () => {
    vi.spyOn(engine, 'readChannelTiming').mockReturnValue(false)
    setChannels([channel('loading')])
    expect(setPlan).not.toHaveBeenCalled()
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
