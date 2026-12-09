import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'
import { AudioEngine } from '../src/audio/AudioEngine'
import { CuePlayer } from '../src/audio/CuePlayer'
import { hasPlayableMedia, mediaKeyOf, registerProjectVideos } from '../src/audio/mediaSource'
import { firstMusicOf } from '../src/app/stepRunner'
import { createCue } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'

// Linha de vídeo com som: toca pelo mesmo caminho das músicas, mas o <video> vem da pasta "midia"
// do app (URL registrada no motor) em vez de um Blob do banco. Web Audio e mídia de mentira (Node).

class FakeParam {
  value: number
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(): void {}
  setValueAtTime(value: number): void {
    this.value = value
  }
  linearRampToValueAtTime(value: number): void {
    this.value = value
  }
  setTargetAtTime(): void {}
  setValueCurveAtTime(): void {}
}

class FakeNode {
  connect(): void {}
  disconnect(): void {}
}

class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
  }
}

class FakeBiquad extends FakeGain {
  readonly frequency = new FakeParam(350)
  readonly Q = new FakeParam(1)
}

class FakeAnalyser extends FakeNode {
  getFloatTimeDomainData(): void {}
}

class FakeCompressor extends FakeNode {
  reduction = 0
}

/** Mídia de mentira: pronta na hora, sem som. */
class FakeMedia extends EventTarget {
  preload = ''
  readyState = 4
  paused = true
  ended = false
  duration = 30
  error = null
  currentTime = 0
  crossOrigin: string | null = null
  /** `crossOrigin` no momento em que o `src` foi posto (tem que vir antes, senão o som sai mudo). */
  crossOriginAtSrc: string | null = null
  private source = ''
  get src(): string {
    return this.source
  }
  set src(value: string) {
    this.source = value
    this.crossOriginAtSrc = this.crossOrigin
  }
  play(): Promise<void> {
    this.paused = false
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
  }
  load(): void {}
  removeAttribute(): void {}
}

class FakeVideo extends FakeMedia {
  playsInline = false
  muted = true
}

const videos: FakeVideo[] = []
const audios: FakeMedia[] = []

const contexts: FakeContext[] = []

class FakeContext extends EventTarget {
  constructor() {
    super()
    contexts.push(this)
  }
  currentTime = 10
  state = 'running'
  sampleRate = 48000
  baseLatency = 0
  outputLatency = 0
  readonly destination = new FakeNode()
  resume(): Promise<void> {
    return Promise.resolve()
  }
  close(): Promise<void> {
    return Promise.resolve()
  }
  createMediaElementSource(): FakeNode {
    return new FakeNode()
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
/** Parar tem micro-fade: o vigia do motor (~20 ms) solta o canal depois da folga do relógio. */
async function stopAndSettle(engine: AudioEngine, cueId: string): Promise<void> {
  engine.stopCue(cueId)
  contexts[0].currentTime += 1
  await new Promise((resolve) => setTimeout(resolve, 80))
}
const URL_V1 = 'https://midia.stagecue.example/v1.mp4'

function videoCue(partial: Partial<Cue> = {}): Cue {
  return createCue({ id: 'c1', name: 'Clipe', assetId: null, video: { file: 'v1.mp4', duration: 30 }, ...partial })
}

function setupPlayer() {
  const notices: string[] = []
  const registry = new AssetRegistry()
  const player = new CuePlayer({
    ctx: new FakeContext() as unknown as AudioContext,
    output: new FakeNode() as unknown as AudioNode,
    registry,
    loopCrossfade: () => 1,
    onChange: () => undefined,
    notice: (_level, message) => notices.push(message),
    onFollowDue: () => undefined,
    onFollowCommitted: () => undefined,
  })
  return { player, registry, notices }
}

beforeEach(() => {
  videos.length = 0
  audios.length = 0
  contexts.length = 0
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeBiquad)
  vi.stubGlobal('DynamicsCompressorNode', FakeCompressor)
  vi.stubGlobal('WaveShaperNode', FakeNode)
  vi.stubGlobal('ChannelSplitterNode', FakeNode)
  vi.stubGlobal('AnalyserNode', FakeAnalyser)
  vi.stubGlobal(
    'Audio',
    class extends FakeMedia {
      constructor() {
        super()
        audios.push(this)
      }
    },
  )
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag !== 'video') throw new Error(`elemento inesperado: ${tag}`)
      const el = new FakeVideo()
      videos.push(el)
      return el
    },
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  AudioEngine.disposeInstance()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('chave da mídia de uma linha', () => {
  it('mediaKeyOf prefers assetId', () => {
    expect(mediaKeyOf(createCue({ assetId: 'a1', video: { file: 'v1.mp4', duration: 3 } }))).toBe('a1')
    expect(mediaKeyOf(videoCue())).toBe('video:v1.mp4')
    expect(mediaKeyOf(createCue({ assetId: null }))).toBeNull()
  })

  it('tocável = tem chave e o motor tem o arquivo (Blob ou URL da pasta "midia")', () => {
    const registry = new AssetRegistry()
    expect(hasPlayableMedia(videoCue(), registry)).toBe(false)
    registry.setUrl('video:v1.mp4', URL_V1, 30)
    expect(hasPlayableMedia(videoCue(), registry)).toBe(true)
    expect(registry.hasSource('video:v1.mp4')).toBe(true)
    expect(registry.getDuration('video:v1.mp4')).toBe(30)
    expect(registry.acquireUrl('video:v1.mp4')).toBe(URL_V1)
    registry.releaseUrl('video:v1.mp4')
    expect(registry.liveUrlCount).toBe(0) // URL fixa: nada para revogar
    expect(hasPlayableMedia(createCue({ assetId: null }), registry)).toBe(false)
    registry.clear()
    expect(registry.hasSource('video:v1.mp4')).toBe(false)
  })

  it('o TOCAR pré-arma a linha de vídeo como uma música', () => {
    const cues = [videoCue()]
    expect(firstMusicOf(cues, 0)?.id).toBe('c1')
  })
})

describe('CuePlayer: linha de vídeo', () => {
  it('video cue plays through registry url', async () => {
    const { player, registry, notices } = setupPlayer()
    registry.setUrl('video:v1.mp4', URL_V1, 30)
    const id = player.play(videoCue())
    expect(id).not.toBeNull()
    await flush()
    expect(notices).toEqual([])
    expect(audios).toHaveLength(0)
    expect(videos).toHaveLength(1)
    const [el] = videos
    expect(el.src).toBe(URL_V1)
    expect(el.crossOriginAtSrc).toBe('anonymous')
    expect(el.playsInline).toBe(true)
    expect(el.muted).toBe(false)
    expect(el.paused).toBe(false)
    expect(player.get(id ?? '')?.videoElement()).toBe(el)
  })

  it('música comum continua num <audio> e não tem imagem', async () => {
    const { player, registry } = setupPlayer()
    registry.setBlob('a1', new Blob([new Uint8Array([1, 2, 3])]), 100)
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:a1', revokeObjectURL: () => undefined })
    const id = player.play(createCue({ id: 'm1', name: 'Hino', assetId: 'a1' }))
    await flush()
    expect(videos).toHaveLength(0)
    expect(audios).toHaveLength(1)
    expect(player.get(id ?? '')?.videoElement()).toBeNull()
  })

  it('video cue missing file reports o vídeo não está neste computador', () => {
    const { player, notices } = setupPlayer()
    expect(player.play(videoCue())).toBeNull()
    expect(notices).toEqual(['"Clipe": o vídeo não está neste computador'])
    expect(videos).toHaveLength(0)
  })

  it('pré-armar uma linha de vídeo sem arquivo não abre nada', () => {
    const { player } = setupPlayer()
    player.arm(videoCue())
    expect(videos).toHaveLength(0)
  })
})

describe('AudioEngine: fim dos disparos e imagem do canal', () => {
  it('channel end listeners all fire with cut flag', async () => {
    const engine = AudioEngine.get()
    await engine.activate()
    engine.registry.setUrl('video:v1.mp4', URL_V1, 30)
    const ends: string[] = []
    engine.setChannelEndHandler((cueId, _ch, cut) => ends.push(`handler:${cueId}:${cut}`))
    engine.addChannelEndListener((cueId, _ch, cut) => ends.push(`a:${cueId}:${cut}`))
    const off = engine.addChannelEndListener((cueId, _ch, cut) => ends.push(`b:${cueId}:${cut}`))
    const id = engine.playCue(videoCue())
    expect(id).not.toBeNull()
    await flush()
    expect(engine.videoOf(id ?? '')).toBe(videos[0])
    expect(engine.videoOf('nenhum')).toBeNull()
    await stopAndSettle(engine, 'c1')
    expect(ends).toEqual(['handler:c1:true', 'a:c1:true', 'b:c1:true'])
    expect(engine.videoOf(id ?? '')).toBeNull()

    off()
    ends.length = 0
    engine.playCue(videoCue({ id: 'c2' }))
    await flush()
    await stopAndSettle(engine, 'c2')
    expect(ends).toEqual(['handler:c2:true', 'a:c2:true'])
  })
})

describe('registro dos vídeos do evento ao abrir', () => {
  const cues = (): Cue[] => [
    videoCue(),
    createCue({ id: 'c2', assetId: 'a1', screen: { kind: 'video', video: { file: 'fundo.webm', duration: 0 } } }),
    createCue({ id: 'c3', assetId: null, video: { file: 'falta.mp4', duration: 12 } }),
  ]
  const url = (file: string): string => `https://midia.stagecue.example/${file}`

  it('registra só os arquivos que estão na pasta "midia"', async () => {
    const registry = new AssetRegistry()
    await registerProjectVideos(registry, cues(), { list: () => Promise.resolve(new Set(['v1.mp4', 'fundo.webm'])), url })
    expect(registry.acquireUrl('video:v1.mp4')).toBe(url('v1.mp4'))
    expect(registry.getDuration('video:v1.mp4')).toBe(30)
    expect(registry.hasSource('video:fundo.webm')).toBe(true)
    expect(registry.hasSource('video:falta.mp4')).toBe(false)
  })

  it('sem resposta do app em 5 s: registra todos (na dúvida, tenta tocar)', async () => {
    vi.useFakeTimers()
    try {
      const registry = new AssetRegistry()
      const done = registerProjectVideos(registry, cues(), { list: () => new Promise<Set<string>>(() => undefined), url })
      await vi.advanceTimersByTimeAsync(5000)
      await done
      expect(['v1.mp4', 'fundo.webm', 'falta.mp4'].every((f) => registry.hasSource(`video:${f}`))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('no navegador (sem lista): nenhum vídeo fica tocável', async () => {
    const registry = new AssetRegistry()
    await registerProjectVideos(registry, cues(), { list: null, url })
    expect(registry.hasSource('video:v1.mp4')).toBe(false)
  })
})
