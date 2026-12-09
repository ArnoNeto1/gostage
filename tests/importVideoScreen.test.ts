import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addCuesFromFiles, type ImportDeps } from '../src/app/importActions'
import { copyScreenVideo, type ScreenVideoDeps } from '../src/app/screenVideo'
import { describeMediaError } from '../src/audio/mediaSegment'
import { rowMedia } from '../src/audio/mediaSource'
import { createProject } from '../src/domain/defaults'
import { followTarget } from '../src/domain/lists'
import { clampVideoTrim, cueMediaDuration, isScreenVideoFile } from '../src/domain/screen'
import type { AssetMeta, Cue } from '../src/domain/types'
import { EMPTY_HISTORY } from '../src/store/history'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const store = () => useProjectStore.getState()
const cues = () => store().project?.cues ?? []
const file = (name: string): File => new File(['x'], name)

function fakeMeta(id: string, name: string): AssetMeta {
  return { id, projectId: 'p', name, mimeType: 'audio/wav', size: 1, duration: 42, createdAt: 0, loudness: null } as AssetMeta
}

function fakeDeps(desktop = true): ImportDeps & { video: ScreenVideoDeps; calls: { audio: string[]; video: string[]; registered: unknown[][] } } {
  const calls = { audio: [] as string[], video: [] as string[], registered: [] as unknown[][] }
  const video: ScreenVideoDeps = {
    importVideo: async (f, onProgress) => {
      calls.video.push(f.name)
      onProgress?.(0.5)
      return { fileName: `v${calls.video.length}.${f.name.split('.').pop()}`, size: 1 }
    },
    probeDuration: async () => 93.5,
    register: (...args) => void calls.registered.push(args),
    url: (name) => `https://midia/${name}`,
  }
  return {
    calls,
    desktop: () => desktop,
    importAudio: async (f) => {
      calls.audio.push(f.name)
      const meta = fakeMeta(`a${calls.audio.length}`, f.name)
      useProjectStore.setState((s) => ({ assets: { ...s.assets, [meta.id]: meta } }))
      return meta
    },
    video,
  }
}

beforeEach(() => {
  useProjectStore.setState({ project: createProject('Formatura'), assets: {}, history: EMPTY_HISTORY })
})

afterEach(() => {
  useProjectStore.setState({ project: null, assets: {}, history: EMPTY_HISTORY })
  useUiStore.setState({ toasts: [] })
})

describe('addCuesFromFiles com vídeo', () => {
  it('screen mode creates video cue with file and duration', async () => {
    const deps = fakeDeps()
    const progress: (string | null)[] = []
    const added = await addCuesFromFiles([file('Abertura.mp4')], (t) => progress.push(t), undefined, 'screen', deps)
    expect(added).toBe(1)
    expect(deps.calls.audio).toEqual([])
    const [cue] = cues()
    expect(cue).toMatchObject({ name: 'Abertura', assetId: null, video: { file: 'v1.mp4', duration: 93.5 } })
    expect(deps.calls.registered).toEqual([['video:v1.mp4', 'https://midia/v1.mp4', 93.5]])
    expect(progress).toContain('Copiando o vídeo… 50%')
    expect(progress.at(-1)).toBeNull()
  })

  it('sound mode keeps today\'s audio extraction', async () => {
    const deps = fakeDeps()
    await addCuesFromFiles([file('Abertura.mp4')], undefined, undefined, 'sound', deps)
    expect(deps.calls.video).toEqual([])
    expect(deps.calls.audio).toEqual(['Abertura.mp4'])
    expect(cues()[0]).toMatchObject({ assetId: 'a1' })
    expect(cues()[0].video).toBeUndefined()
  })

  it('browser forces sound mode', async () => {
    const deps = fakeDeps(false)
    await addCuesFromFiles([file('Abertura.mov')], undefined, undefined, 'screen', deps)
    expect(deps.calls.video).toEqual([])
    expect(deps.calls.audio).toEqual(['Abertura.mov'])
  })

  it('webm video accepted in screen mode', async () => {
    const deps = fakeDeps()
    await addCuesFromFiles([file('clipe.webm'), file('fundo.mp3')], undefined, undefined, 'screen', deps)
    expect(deps.calls.video).toEqual(['clipe.webm'])
    expect(deps.calls.audio).toEqual(['fundo.mp3'])
    expect(cues().map((c) => c.video?.file ?? c.assetId)).toEqual(['v1.webm', 'a1'])
    // No modo do som, .webm continua áudio como hoje.
    const sound = fakeDeps()
    await addCuesFromFiles([file('clipe.webm')], undefined, undefined, 'sound', sound)
    expect(sound.calls.audio).toEqual(['clipe.webm'])
  })

  it('falha na cópia vira aviso e não para os outros arquivos', async () => {
    const deps = fakeDeps()
    deps.video.importVideo = async () => Promise.reject(new Error('Sem espaço no disco: faltam 120 MB.'))
    const added = await addCuesFromFiles([file('a.mp4'), file('b.mp3')], undefined, undefined, 'screen', deps)
    expect(added).toBe(1)
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Sem espaço no disco: faltam 120 MB.'])
  })
})

describe('copyScreenVideo', () => {
  it('duração desconhecida (0) não registra duração errada', async () => {
    const deps = fakeDeps().video
    deps.probeDuration = async () => 0
    expect(await copyScreenVideo(file('x.m4v'), undefined, deps)).toEqual({ file: 'v1.m4v', duration: 0 })
  })
})

describe('isScreenVideoFile', () => {
  it('aceita mp4, m4v, mov e webm; recusa mp3', () => {
    for (const n of ['a.mp4', 'a.M4V', 'a.mov', 'a.webm']) expect(isScreenVideoFile(file(n))).toBe(true)
    expect(isScreenVideoFile(file('a.mp3'))).toBe(false)
  })
})

describe('linha de vídeo conta como música', () => {
  const base = (): Cue => store().addCue({ name: 'V', assetId: null, video: { file: 'v.mp4', duration: 60 } }) as Cue

  it('duração vem do vídeo', () => {
    expect(cueMediaDuration(base(), {})).toBe(60)
  })

  it('o recomeçar da lista aceita linha de vídeo', () => {
    expect(followTarget([base(), base()], 1, true)).toEqual({ index: 0, wrap: true })
  })

  it('situação da linha: vídeo presente, vídeo faltando, áudio e sem arquivo', () => {
    const registry = { hasSource: (key: string) => key === 'video:v.mp4' }
    expect(rowMedia(base(), registry)).toBe('ready')
    expect(rowMedia({ ...base(), video: { file: 'outro.mp4', duration: 1 } }, registry)).toBe('missingVideo')
    expect(rowMedia({ ...base(), video: undefined, assetId: 'a' }, registry)).toBe('ready')
    expect(rowMedia({ ...base(), video: undefined }, registry)).toBe('none')
  })

  it('erro de mídia diz vídeo ou áudio', () => {
    const err = { code: 4 } as MediaError
    expect(describeMediaError(err, true)).toBe('Formato de vídeo não suportado pelo navegador')
    expect(describeMediaError(err)).toBe('Formato de áudio não suportado pelo navegador')
  })
})

describe('clampVideoTrim', () => {
  it('Fim no fim do vídeo vira "até o fim"; Começo além do vídeo volta para dentro; Fim antes do Começo vai para depois', () => {
    expect(clampVideoTrim({ trimIn: 5, trimOut: 60 }, 60)).toEqual({ trimIn: 5, trimOut: null })
    expect(clampVideoTrim({ trimIn: 90, trimOut: null }, 60)).toEqual({ trimIn: 59.9, trimOut: null })
    expect(clampVideoTrim({ trimIn: 10, trimOut: 4 }, 60)).toEqual({ trimIn: 10, trimOut: 10.1 })
    expect(clampVideoTrim({ trimIn: 3, trimOut: 500 }, 0)).toEqual({ trimIn: 3, trimOut: 500 })
  })
})
