import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeWav } from '../src/audio/wav'
import { createProject } from '../src/domain/defaults'
import { getAsset } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { importAudioFile } from '../src/services/assetService'
import {
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  VIDEO_PROGRESS,
  VideoAudioError,
  extractVideoAudio,
  videoAudioName,
  videoDurationProblem,
  videoSizeProblem,
  type DecodedAudio,
  type VideoAudioDeps,
} from '../src/services/videoAudio'
import { useProjectStore } from '../src/store/projectStore'

/** Som decodificado de mentira: `channels` canais com `frames` amostras conhecidas. */
function decoded(frames: number, channels = 2, sampleRate = 44100): DecodedAudio {
  const data = Array.from({ length: channels }, (_, c) => Float32Array.from({ length: frames }, (_, i) => Math.sin((i + c * 7) / 9) * 0.6))
  return { numberOfChannels: channels, length: frames, sampleRate, getChannelData: (channel) => data[channel] }
}

/** Leitura de mentira: anota o que foi chamado, na ordem. */
function fakeDeps(overrides: Partial<VideoAudioDeps> = {}): { calls: string[]; deps: VideoAudioDeps } {
  const calls: string[] = []
  return {
    calls,
    deps: {
      readTracks: async () => {
        calls.push('faixas')
        return ['vide', 'soun']
      },
      probeDuration: async () => {
        calls.push('duração')
        return 90
      },
      decode: async (data) => {
        calls.push(`decodifica ${data.byteLength} bytes`)
        return decoded(4410)
      },
      pause: async () => undefined,
      ...overrides,
    },
  }
}

const video = (name = 'Formatura.mp4', bytes = 1000, type = 'video/mp4'): File => new File([new Uint8Array(bytes)], name, { type })

/** Vídeo "grande" sem alocar o arquivo: o tamanho é o que a extração confere primeiro. */
function hugeVideo(size: number): File {
  const file = video()
  Object.defineProperty(file, 'size', { value: size })
  return file
}

const failure = (promise: Promise<unknown>): Promise<VideoAudioError> =>
  promise.then(
    () => {
      throw new Error('deveria ter recusado')
    },
    (err: unknown) => {
      expect(err).toBeInstanceOf(VideoAudioError)
      return err as VideoAudioError
    },
  )

describe('som do vídeo vira WAV', () => {
  it('confere as faixas e a duração, decodifica e grava o WAV de 16 bits com o nome do vídeo', async () => {
    const { calls, deps } = fakeDeps()
    const result = await extractVideoAudio(video('Formatura 2026.mp4', 1000), deps)

    expect(calls).toEqual(['faixas', 'duração', 'decodifica 1000 bytes'])
    expect(result.file.name).toBe('Formatura 2026.wav')
    expect(result.file.type).toBe('audio/wav')
    expect(result.duration).toBeCloseTo(0.1, 10)
    // Os mesmos bytes do encodeWav: cabeçalho PCM 16-bit, estéreo, 44,1 kHz.
    const expected = encodeWav(decoded(4410) as unknown as AudioBuffer)
    expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(new Uint8Array(await expected.arrayBuffer()))
  })

  it('mono fica mono; o WAV é feito em partes, cedendo a vez à interface entre elas', async () => {
    let pauses = 0
    const { deps } = fakeDeps({
      decode: async () => decoded(40_000, 1),
      pause: async () => {
        pauses += 1
      },
    })
    const { file } = await extractVideoAudio(video('clipe.MOV'), deps)
    const view = new DataView(await file.arrayBuffer())
    expect(view.getUint16(22, true)).toBe(1) // canais
    expect(view.getUint32(24, true)).toBe(44100)
    expect(file.size).toBe(44 + 40_000 * 2)
    expect(pauses).toBeGreaterThan(0)
  })

  it('nome do WAV: o do vídeo sem a extensão', () => {
    expect(videoAudioName('Formatura.mp4')).toBe('Formatura.wav')
    expect(videoAudioName('Homenagem aos pais.M4V')).toBe('Homenagem aos pais.wav')
    expect(videoAudioName('IMG_0042.MOV')).toBe('IMG_0042.wav')
    expect(videoAudioName('turma.9.ano.mp4')).toBe('turma.9.ano.wav')
    expect(videoAudioName('.mp4')).toBe('Vídeo.wav')
  })
})

describe('limites do vídeo, com frase clara e antes de ler o arquivo inteiro', () => {
  it('acima de 600 MB: recusa sem ler nada', async () => {
    const { calls, deps } = fakeDeps()
    const err = await failure(extractVideoAudio(hugeVideo(MAX_VIDEO_BYTES + 1), deps))
    expect(err.message).toContain('600 MB')
    expect(err.message).toContain('conversor')
    expect(calls).toEqual([])
    expect(videoSizeProblem(MAX_VIDEO_BYTES)).toBeNull()
  })

  it('mais de 20 min: recusa pela duração do metadata, sem decodificar', async () => {
    const { calls, deps } = fakeDeps({ probeDuration: async () => MAX_VIDEO_SECONDS + 1 })
    const err = await failure(extractVideoAudio(video(), deps))
    expect(err.message).toContain('21 min')
    expect(err.message).toContain('limite')
    expect(err.message).toContain('conversor')
    expect(calls).toEqual(['faixas'])
    expect(videoDurationProblem(MAX_VIDEO_SECONDS)).toBeNull()
  })

  it('duração que o navegador não informa: recusa (sem ela não dá para conferir o limite)', async () => {
    for (const seconds of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { deps } = fakeDeps({ probeDuration: async () => seconds })
      expect((await failure(extractVideoAudio(video(), deps))).message, String(seconds)).toContain('duração')
    }
  })

  it('vídeo sem faixa de áudio: recusa antes de abrir o vídeo', async () => {
    const { calls, deps } = fakeDeps({ readTracks: async () => ['vide'] })
    expect((await failure(extractVideoAudio(video(), deps))).message).toBe('o vídeo não tem som (nenhuma faixa de áudio).')
    expect(calls).toEqual([])
  })

  it('faixas desconhecidas: segue, e som vazio na decodificação também é "sem som"', async () => {
    const unknown = fakeDeps({ readTracks: async () => null })
    expect((await extractVideoAudio(video(), unknown.deps)).file.size).toBeGreaterThan(44)
    const broken = fakeDeps({ readTracks: () => Promise.reject(new Error('falha de leitura')) })
    expect((await extractVideoAudio(video(), broken.deps)).file.size).toBeGreaterThan(44)
    const empty = fakeDeps({ decode: async () => decoded(0) })
    expect((await failure(extractVideoAudio(video(), empty.deps))).message).toContain('não tem som')
  })

  it('o navegador não lê o som: frase clara; no .mov, sugere converter para MP4', async () => {
    const reject = (): Promise<never> => Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError'))
    const mp4 = await failure(extractVideoAudio(video('festa.mp4'), fakeDeps({ decode: reject }).deps))
    expect(mp4.message).toContain('não conseguiu ler o som deste vídeo')
    const mov = await failure(extractVideoAudio(video('festa.mov', 1000, 'video/quicktime'), fakeDeps({ decode: reject }).deps))
    expect(mov.message).toContain('.mov')
    expect(mov.message).toContain('Converta o vídeo para MP4')
    const noMeta = await failure(extractVideoAudio(video('festa.mov'), fakeDeps({ probeDuration: reject }).deps))
    expect(noMeta.message).toContain('Converta o vídeo para MP4')
  })

  it('o limite de quem chama (efeito: 10 min) vale antes de decodificar', async () => {
    const { calls, deps } = fakeDeps({ probeDuration: async () => 11 * 60 })
    const err = await failure(extractVideoAudio(video(), deps, (seconds) => (seconds > 600 ? 'longo demais para efeito.' : null)))
    expect(err.message).toBe('longo demais para efeito.')
    expect(calls).toEqual(['faixas'])
  })
})

describe('importar um vídeo no evento', () => {
  beforeEach(() => {
    useProjectStore.setState({ project: createProject('Formatura'), assets: {} })
  })

  afterEach(async () => {
    useProjectStore.setState({ project: null, assets: {} })
    await closeDb()
    await deleteDB(DB_NAME)
  })

  it('entra só o som, como WAV com o nome do vídeo; o progresso avisa a extração', async () => {
    const steps: string[] = []
    const { deps } = fakeDeps()
    const meta = await importAudioFile(video('Valsa.mp4', 2000), { onProgress: (text) => steps.push(text), videoDeps: deps })

    expect(steps).toEqual([VIDEO_PROGRESS])
    expect(meta).toMatchObject({ name: 'Valsa.wav', mimeType: 'audio/wav', size: 44 + 4410 * 4 })
    expect(meta.duration).toBeCloseTo(0.1, 10)
    const stored = await getAsset(meta.id)
    expect(stored?.blob.type).toBe('audio/wav')
    expect(stored?.blob.size).toBe(44 + 4410 * 4)
    expect(useProjectStore.getState().assets[meta.id]?.name).toBe('Valsa.wav')
  })

  it('erros do vídeo saem com o nome do arquivo; efeito longo demais é recusado antes de decodificar', async () => {
    const { calls, deps } = fakeDeps({ probeDuration: async () => 11 * 60 })
    await expect(importAudioFile(video('Abertura.mp4'), { asPad: true, videoDeps: deps })).rejects.toThrow(
      /^"Abertura\.mp4": um efeito de 11 min é longo demais/,
    )
    expect(calls).toEqual(['faixas'])
    const silent = fakeDeps({ readTracks: async () => ['vide'] })
    await expect(importAudioFile(video('Mudo.mp4'), { videoDeps: silent.deps })).rejects.toThrow('"Mudo.mp4": o vídeo não tem som')
  })

  it('formato não aceito: o aviso cita o MP4', async () => {
    await expect(importAudioFile(new File([new Uint8Array(3)], 'filme.avi', { type: 'video/x-msvideo' }))).rejects.toThrow(
      'não é um formato aceito (MP3, WAV, OGG, M4A, MP4...)',
    )
  })
})
