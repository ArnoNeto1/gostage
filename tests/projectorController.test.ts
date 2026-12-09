import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelInfo, ChannelStatus } from '../src/audio/types'
import { createCue } from '../src/domain/defaults'
import { PHOTO_FADE_MS, SLIDE_FADE_MS } from '../src/domain/screen'
import type { Cue } from '../src/domain/types'
import { createProjectorController, type LoopVideo, type ProjectorDeps } from '../src/projector/projectorController'
import type { ScreenEntry } from '../src/projector/screenStack'
import type { ScreenContent } from '../src/projector/view'

// O controle do telão com dublês: motor (snapshots e fim de canal), fotos, janela, prévia e relógio manuais.

class FakeStream {
  readonly tracks: FakeTrack[]
  constructor(tracks: FakeTrack[]) {
    this.tracks = tracks
  }
  getTracks(): FakeTrack[] {
    return this.tracks
  }
  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'video')
  }
}
interface FakeTrack {
  kind: string
  stopped: boolean
  stop(): void
}
const track = (): FakeTrack => ({ kind: 'video', stopped: false, stop() { this.stopped = true } })

const ch = (id: string, cueId: string, status: ChannelStatus): ChannelInfo => ({
  id, cueId, name: `Nome ${cueId}`, status, loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null,
})

interface Fake {
  deps: ProjectorDeps
  cues: Map<string, Cue>
  photos: Set<string>
  acquired: Map<string, number>
  fixed: string | null
  open: boolean
  clock: number
  shown: Array<[ScreenContent, number]>
  previews: ScreenContent[]
  toasts: string[]
  published: Array<{ entries: readonly ScreenEntry[]; blank: boolean }>
  timers: Map<number, { fn: () => void; at: number }>
  loops: string[]
  loopDisposed: string[]
  /** Quanto falta do fade do som de cada canal (s). */
  fadeLeft: Map<string, number>
  snapshot(channels: ChannelInfo[]): void
  end(cueId: string, channelId: string): void
  /** Avança o relógio e dispara os timers vencidos. */
  advance(ms: number): void
}

function fake(): Fake {
  let onSnapshot: ((s: { channels: readonly ChannelInfo[] }) => void) | null = null
  let onEnd: ((cueId: string, channelId: string, cut: boolean) => void) | null = null
  let nextTimer = 1
  const f: Fake = {
    cues: new Map(),
    photos: new Set(['logo', 'a', 'b', 'c', 'p']),
    acquired: new Map(),
    fixed: null,
    open: true,
    clock: 0,
    shown: [],
    previews: [],
    toasts: [],
    published: [],
    timers: new Map(),
    loops: [],
    loopDisposed: [],
    fadeLeft: new Map(),
    snapshot: (channels) => onSnapshot?.({ channels }),
    end: (cueId, channelId) => onEnd?.(cueId, channelId, false),
    advance: (ms) => {
      const target = f.clock + ms
      for (;;) {
        const due = [...f.timers.entries()].filter(([, t]) => t.at <= target).sort((x, y) => x[1].at - y[1].at)[0]
        if (!due) break
        f.timers.delete(due[0])
        f.clock = Math.max(f.clock, due[1].at)
        due[1].fn()
      }
      f.clock = target
    },
    deps: {
      subscribeEngine: (fn) => {
        onSnapshot = fn
        return () => (onSnapshot = null)
      },
      addEndListener: (fn) => {
        onEnd = fn
        return () => (onEnd = null)
      },
      fadeLeftOf: (channelId) => f.fadeLeft.get(channelId) ?? 0,
      videoOf: (channelId) =>
        ({ captureStream: () => new FakeStream([track()]), id: channelId }) as unknown as HTMLVideoElement,
      cueOf: (id) => f.cues.get(id),
      photoUrl: (id) => {
        if (!f.photos.has(id)) return null
        f.acquired.set(id, (f.acquired.get(id) ?? 0) + 1)
        return `blob:${id}`
      },
      releasePhotoUrl: (id) => f.acquired.set(id, (f.acquired.get(id) ?? 0) - 1),
      fixedImageId: () => f.fixed,
      screen: () => (f.open ? { show: (content, fadeMs) => f.shown.push([content, fadeMs]) } : null),
      preview: (content) => f.previews.push(content),
      publish: (entries, blank) => f.published.push({ entries, blank }),
      loopVideo: (file): LoopVideo => {
        f.loops.push(file)
        const stream = new FakeStream([track()]) as unknown as MediaStream
        return { stream: () => stream, dispose: () => f.loopDisposed.push(file) }
      },
      now: () => f.clock,
      setTimer: (fn, ms) => {
        const id = nextTimer++
        f.timers.set(id, { fn, at: f.clock + ms })
        return id
      },
      clearTimer: (id) => void f.timers.delete(id as number),
      toastOnce: (m) => f.toasts.push(m),
    },
  }
  return f
}

const video = (id: string, fadeIn = 0): Cue =>
  createCue({ id, name: id, assetId: null, video: { file: `${id}.mp4`, duration: 10 }, fadeIn })
const song = (id: string, extra: Partial<Cue> = {}): Cue => createCue({ id, name: id, assetId: 'x', ...extra })

const last = (f: Fake): [ScreenContent, number] => f.shown[f.shown.length - 1]
const image = (url: string): ScreenContent => ({ kind: 'image', url })
const BLACK: ScreenContent = { kind: 'black' }

let f: Fake
let ctl: ReturnType<typeof createProjectorController>

beforeEach(() => {
  vi.stubGlobal('MediaStream', FakeStream)
  f = fake()
})
afterEach(() => {
  ctl?.dispose()
  vi.unstubAllGlobals()
})

describe('controle do telão', () => {
  it('video channel start shows stream and end returns to fixed screen', () => {
    f.fixed = 'logo'
    f.cues.set('v', video('v', 2))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 'v', 'loading')])
    expect(f.shown).toEqual([]) // ainda carregando: nada muda
    f.snapshot([ch('c1', 'v', 'playing')])
    const [content, fade] = last(f)
    expect(content.kind).toBe('stream')
    expect(fade).toBe(2000) // fade-in do som (2 s) > 0,5 s
    const stream = (content as unknown as { stream: FakeStream }).stream
    expect(stream).toBeInstanceOf(FakeStream)
    expect(stream.tracks).toHaveLength(1)
    f.end('v', 'c1')
    expect(last(f)).toEqual([image('blob:logo'), PHOTO_FADE_MS])
    // A imagem do vídeo para depois da fusão.
    f.advance(PHOTO_FADE_MS + 200)
    expect(stream.tracks[0].stopped).toBe(true)
  })

  it('video fade is at least 0,5 s and fading channel leaves the screen', () => {
    f.cues.set('v', video('v', 0))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 'v', 'playing')])
    expect(last(f)[1]).toBe(PHOTO_FADE_MS)
    f.snapshot([ch('c1', 'v', 'fading')])
    expect(last(f)).toEqual([BLACK, PHOTO_FADE_MS])
    // Mesmo que volte a "playing" depois, não entra de novo.
    const count = f.shown.length
    f.snapshot([ch('c1', 'v', 'playing')])
    expect(f.shown).toHaveLength(count)
  })

  it('attached photo shows while song plays and leaves when it stops', () => {
    f.cues.set('s', song('s', { screen: { kind: 'photo', assetId: 'p' } }))
    f.cues.set('plain', song('plain'))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c0', 'plain', 'playing')])
    expect(f.shown).toEqual([]) // música sem imagem: o telão não muda
    f.snapshot([ch('c0', 'plain', 'playing'), ch('c1', 's', 'playing')])
    expect(last(f)).toEqual([image('blob:p'), PHOTO_FADE_MS])
    f.snapshot([ch('c0', 'plain', 'playing'), ch('c1', 's', 'stopping')])
    expect(last(f)).toEqual([BLACK, PHOTO_FADE_MS])
    f.advance(1000)
    expect(f.acquired.get('p')).toBe(0) // a URL da foto foi devolvida
  })

  it('attached loop video plays muted and is disposed when the song ends', () => {
    f.cues.set('s', song('s', { screen: { kind: 'video', video: { file: 'loop.mp4', duration: 5 } } }))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 's', 'playing')])
    expect(f.loops).toEqual(['loop.mp4'])
    expect(last(f)[0].kind).toBe('stream')
    f.snapshot([])
    expect(last(f)).toEqual([BLACK, PHOTO_FADE_MS])
    f.advance(1000)
    expect(f.loopDisposed).toEqual(['loop.mp4'])
  })

  it('video over slideshow returns to slideshow on end', () => {
    f.cues.set('v', video('v'))
    ctl = createProjectorController(f.deps)
    f.clock = 0
    ctl.show({ kind: 'slideshow', id: 'seq', assetIds: ['a', 'b', 'c'], seconds: 5, startedAt: 0 })
    expect(last(f)).toEqual([image('blob:a'), PHOTO_FADE_MS])
    f.advance(2000)
    f.snapshot([ch('c1', 'v', 'playing')])
    expect(last(f)[0].kind).toBe('stream')
    f.advance(5000) // a sequência continua contando por baixo, sem aparecer
    expect(last(f)[0].kind).toBe('stream')
    f.end('v', 'c1')
    // 7 s desde o começo: a segunda foto, com a fusão de toda troca.
    expect(last(f)).toEqual([image('blob:b'), PHOTO_FADE_MS])
  })

  it('slideshow advances on timer with 1000 ms fade', () => {
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'slideshow', id: 'seq', assetIds: ['a', 'b'], seconds: 5, startedAt: 0 })
    expect(last(f)).toEqual([image('blob:a'), PHOTO_FADE_MS])
    f.advance(5000)
    expect(last(f)).toEqual([image('blob:b'), SLIDE_FADE_MS])
    f.advance(5000)
    expect(last(f)).toEqual([image('blob:a'), SLIDE_FADE_MS]) // repete do começo
    expect(f.shown).toHaveLength(3)
  })

  it('missing photo is skipped to the previous active entry', () => {
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'logo' })
    expect(() => ctl.show({ kind: 'photo', id: 'p2', assetId: 'sumiu' })).not.toThrow()
    expect(f.shown).toEqual([[image('blob:logo'), PHOTO_FADE_MS]])
  })

  it('closed telão toasts once per video', () => {
    f.open = false
    f.cues.set('v', video('v'))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 'v', 'playing')])
    f.snapshot([ch('c1', 'v', 'paused')])
    f.snapshot([ch('c1', 'v', 'playing')])
    expect(f.toasts).toEqual(['Telão fechado: Nome v está tocando só o som'])
    f.snapshot([ch('c2', 'v', 'playing')])
    expect(f.toasts).toHaveLength(2)
    expect(f.previews.at(-1)?.kind).toBe('stream') // a prévia mostra mesmo com o telão fechado
  })

  it('clearAll shows fixed image', () => {
    f.fixed = 'logo'
    f.cues.set('v', video('v'))
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'a' })
    f.snapshot([ch('c1', 'v', 'playing')])
    ctl.clearAll()
    expect(last(f)).toEqual([image('blob:logo'), PHOTO_FADE_MS])
    expect(f.published.at(-1)).toEqual({ entries: [], blank: false })
    // O canal parando depois não volta para o telão.
    const count = f.shown.length
    f.snapshot([ch('c1', 'v', 'stopping')])
    f.snapshot([ch('c1', 'v', 'playing')])
    expect(f.shown).toHaveLength(count)
  })

  it('toggleBlank covers with the fixed screen and shows again', () => {
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'a' })
    ctl.toggleBlank()
    expect(last(f)).toEqual([BLACK, PHOTO_FADE_MS])
    expect(f.published.at(-1)?.blank).toBe(true)
    ctl.toggleBlank()
    expect(last(f)).toEqual([image('blob:a'), PHOTO_FADE_MS])
    expect(f.published.at(-1)?.blank).toBe(false)
  })

  it('remove takes a photo off and the one below comes back', () => {
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'a' })
    ctl.show({ kind: 'photo', id: 'p2', assetId: 'b' })
    ctl.remove('p2')
    expect(last(f)).toEqual([image('blob:a'), PHOTO_FADE_MS])
    expect(f.published.at(-1)?.entries.map((e) => e.id)).toEqual(['p1'])
  })

  it('preview gets every change', () => {
    f.cues.set('v', video('v'))
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'a' })
    ctl.show({ kind: 'slideshow', id: 'seq', assetIds: ['b', 'c'], seconds: 2, startedAt: 0 })
    f.advance(2000)
    f.snapshot([ch('c1', 'v', 'playing')])
    ctl.toggleBlank()
    ctl.toggleBlank()
    ctl.clearAll()
    expect(f.shown.length).toBe(7)
    expect(f.previews).toEqual(f.shown.map(([content]) => content))
  })

  it('refresh shows the current content again on a reopened telão', () => {
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'a' })
    ctl.refresh()
    expect(f.shown).toEqual([
      [image('blob:a'), PHOTO_FADE_MS],
      [image('blob:a'), 0],
    ])
  })

  it('fixed image change shows when nothing is active', () => {
    ctl = createProjectorController(f.deps)
    ctl.update()
    expect(f.shown).toEqual([])
    f.fixed = 'logo'
    ctl.update()
    expect(last(f)).toEqual([image('blob:logo'), PHOTO_FADE_MS])
  })

  it('video image fades out with cue.fadeOut at the end', () => {
    f.cues.set('v', video('v'))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 'v', 'playing')])
    // Fim automático (ou Trim Out): o som entra no fade-out da faixa, 3 s.
    f.fadeLeft.set('c1', 3)
    f.snapshot([ch('c1', 'v', 'fading')])
    expect(last(f)).toEqual([BLACK, 3000])
    // A captura só para depois da fusão inteira.
    const stream = (f.shown[0][0] as unknown as { stream: FakeStream }).stream
    f.advance(2000)
    expect(stream.tracks[0].stopped).toBe(false)
    f.advance(2000)
    expect(stream.tracks[0].stopped).toBe(true)
  })

  it('operator lower-stop fades image with manualFadeOut', () => {
    f.cues.set('s', song('s', { screen: { kind: 'photo', assetId: 'p' } }))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 's', 'playing')])
    f.fadeLeft.set('c1', 4) // Abaixar e parar: o fade do operador (manualFadeOut)
    f.snapshot([ch('c1', 's', 'fading')])
    expect(last(f)).toEqual([BLACK, 4000])
  })

  it('short sound fade still leaves with at least 0,5 s', () => {
    f.cues.set('v', video('v'))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 'v', 'playing')])
    f.fadeLeft.set('c1', 0.1)
    f.snapshot([ch('c1', 'v', 'fading')])
    expect(last(f)).toEqual([BLACK, PHOTO_FADE_MS])
  })

  it('fading channel under another entry does not change the screen', () => {
    f.cues.set('v', video('v'))
    f.cues.set('w', video('w'))
    ctl = createProjectorController(f.deps)
    f.snapshot([ch('c1', 'v', 'playing')])
    // Crossfade: a nova entra por cima e a antiga sai por baixo, sem troca a mais.
    f.fadeLeft.set('c1', 3)
    f.snapshot([ch('c1', 'v', 'fading'), ch('c2', 'w', 'playing')])
    expect(f.shown).toHaveLength(2)
    expect(last(f)[0].kind).toBe('stream')
  })

  it('fadeAll clears with fadeAllDuration', () => {
    f.fixed = 'logo'
    ctl = createProjectorController(f.deps)
    ctl.show({ kind: 'photo', id: 'p1', assetId: 'a' })
    ctl.clearAll(6000)
    expect(last(f)).toEqual([image('blob:logo'), 6000])
    ctl.show({ kind: 'photo', id: 'p2', assetId: 'b' })
    ctl.clearAll() // Parar tudo e Pânico
    expect(last(f)).toEqual([image('blob:logo'), PHOTO_FADE_MS])
  })
})
