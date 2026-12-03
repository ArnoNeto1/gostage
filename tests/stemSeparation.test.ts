import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetMeta, Cue } from '../src/domain/types'
import { planeView } from '../src/services/separationProtocol'
import type { StereoSource } from '../src/services/stemDecode'
import {
  STEM_PEAK_CEILING,
  cancelSeparation,
  closeSeparation,
  guardStemPeaks,
  isSeparating,
  openSeparation,
  startSeparation,
  useStemSeparation,
  type SeparationDeps,
} from '../src/services/stemSeparation'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'
import { FakeHost } from './fakeSeparationHost'

const engine = AudioEngine.get()
const FRAMES = 1000
let active = 0
let host: FakeHost
let imported: { blob: Blob; name: string }[] = []
let original: Cue

/** Som tocando (faixa, efeito ou prévia): o motor conta e o espelho dele avisa a interface. */
function setActive(count: number): void {
  active = count
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, activeCount: count } })
}

const mix = (i: number, channel: number): number => (channel === 0 ? Math.sin(i / 10) : Math.cos(i / 7)) * 0.5

/** Decodificação de mentira: `frames` amostras estéreo conhecidas. */
const decodeOf =
  (frames: number): SeparationDeps['decode'] =>
  async () =>
    ({
      frames,
      copyTo(left, right) {
        for (let i = 0; i < frames; i++) {
          left[i] = mix(i, 0)
          right[i] = mix(i, 1)
        }
      },
    }) satisfies StereoSource

const deps = (overrides: Partial<SeparationDeps> = {}): Partial<SeparationDeps> => ({
  host,
  decode: decodeOf(FRAMES),
  readBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }),
  importAudio: async (blob, name): Promise<AssetMeta> => {
    imported.push({ blob, name })
    return {
      id: `asset-${imported.length}`,
      projectId: 'p1',
      name,
      mimeType: 'audio/wav',
      size: blob.size,
      duration: FRAMES / 44100,
      createdAt: 1,
      loudness: null,
    }
  },
  hostTimeoutMs: 2000,
  ...overrides,
})

type Sent = { type: string; id: string; frames?: number }

/**
 * App de mentira: entrega o buffer, "separa" (instrumental = 0,75 × mistura; voz = o resto), manda o
 * progresso e o fim. Com `hold`, para depois do primeiro trecho e só responde ao cancelar.
 */
function fakeApp({ hold = false, segments = 3 } = {}): void {
  let buffer: ArrayBuffer | null = null
  const original = host.post.bind(host)
  host.post = (message: object) => {
    original(message)
    const m = message as Sent
    const later = (fn: () => void): void => void setTimeout(fn, 0)
    if (m.type === 'stagecue:separate:start') later(() => (buffer = host.give(m.id, m.frames ?? 0)))
    if (m.type === 'stagecue:separate:cancel') later(() => host.emit({ type: 'stagecue:separate:canceled', id: m.id }))
    if (m.type !== 'stagecue:separate:input-ready' || !buffer) return
    const shared = buffer
    later(() => {
      host.emit({ type: 'stagecue:separate:progress', id: m.id, done: 0, total: segments })
      host.emit({ type: 'stagecue:separate:progress', id: m.id, done: 1, total: segments })
      if (hold) return
      for (const channel of [0, 1]) {
        const plane = planeView(shared, FRAMES, channel)
        const vocal = planeView(shared, FRAMES, channel + 2)
        for (let i = 0; i < FRAMES; i++) {
          vocal[i] = plane[i] * 0.25
          plane[i] = plane[i] * 0.75
        }
      }
      for (let done = 2; done <= segments; done++) host.emit({ type: 'stagecue:separate:progress', id: m.id, done, total: segments })
      host.emit({ type: 'stagecue:separate:done', id: m.id, frames: FRAMES })
    })
  }
}

const names = (): string[] => useProjectStore.getState().project?.cues.map((cue) => cue.name) ?? []
const sentTypes = (): string[] => host.sent.map((message) => (message as Sent).type)

beforeEach(() => {
  host = new FakeHost()
  imported = []
  setActive(0)
  vi.spyOn(engine, 'getActiveCount').mockImplementation(() => active)
  useUiStore.setState({ mode: 'edit', toasts: [], editingCueId: 'c1' })
  useStemSeparation.setState({ phase: 'idle', cueId: null, cueName: '', done: 0, total: 0, startedAt: null, error: null })
  const project = createProject('Formatura')
  original = createCue({
    id: 'c1',
    name: 'Hino',
    assetId: 'a1',
    tag: 'hino',
    note: 'Todos de pé.',
    trimIn: 1.5,
    trimOut: 20,
    fadeIn: 2,
    fadeOut: 3,
    volume: 0.8,
    transition: 'crossfade',
    crossfadeDuration: 4,
  })
  project.cues.push(original, createCue({ id: 'c2', name: 'Encerramento', assetId: 'a2' }))
  const meta = (id: string, name: string, duration: number): AssetMeta => ({
    id,
    projectId: project.id,
    name,
    mimeType: 'audio/mpeg',
    size: 3,
    duration,
    createdAt: 1,
    loudness: null,
  })
  useProjectStore.setState({
    project,
    assets: { a1: meta('a1', 'Hino Nacional.mp3', 240), a2: meta('a2', 'Fim.mp3', 60) },
    history: { past: [], future: [], open: null },
  })
})

afterEach(() => {
  cancelSeparation()
  vi.restoreAllMocks()
  useProjectStore.setState({ project: null, assets: {} })
})

describe('separação de voz: faixas novas', () => {
  it('cria "(instrumental)" e "(voz)" logo depois da original, com os mesmos ajustes; a original não muda', async () => {
    fakeApp()
    openSeparation('c1')
    expect(useStemSeparation.getState().phase).toBe('confirm')
    expect(useUiStore.getState().editingCueId).toBeNull() // o editor da faixa fecha
    const phases: string[] = []
    const off = useStemSeparation.subscribe((s) => {
      if (phases.at(-1) !== s.phase) phases.push(s.phase)
    })
    await startSeparation(deps())
    off()

    expect(phases).toEqual(['decoding', 'loading', 'separating', 'saving', 'idle'])
    expect(names()).toEqual(['Hino', 'Hino (instrumental)', 'Hino (voz)', 'Encerramento'])
    const [first, instrumental, vocal] = useProjectStore.getState().project!.cues
    expect(first).toBe(original)
    const settings = (cue: Cue) => ({ ...cue, id: '', name: '', assetId: '' })
    expect(settings(instrumental)).toEqual(settings(original))
    expect(settings(vocal)).toEqual(settings(original))
    expect(new Set([original.id, instrumental.id, vocal.id]).size).toBe(3)
    expect([instrumental.assetId, vocal.assetId]).toEqual(['asset-1', 'asset-2'])
    expect(imported.map((item) => item.name)).toEqual(['Hino Nacional (instrumental).wav', 'Hino Nacional (voz).wav'])
    expect(sentTypes()).toEqual(['stagecue:separate:start', 'stagecue:separate:input-ready'])
    expect(host.sent[0]).toMatchObject({ frames: FRAMES, sampleRate: 44100, channels: 2 })
    expect(host.released).toHaveLength(1) // a página soltou o buffer
    expect(useUiStore.getState().toasts[0]).toMatchObject({ level: 'info' })
    expect(isSeparating()).toBe(false)
  })

  it('os WAV saem em 16 bits, 44,1 kHz, estéreo, com o áudio que o app devolveu', async () => {
    fakeApp()
    openSeparation('c1')
    await startSeparation(deps())
    for (const [index, gain] of [[0, 0.75], [1, 0.25]] as const) {
      const view = new DataView(await imported[index].blob.arrayBuffer())
      expect(view.getUint16(22, true)).toBe(2)
      expect(view.getUint32(24, true)).toBe(44100)
      expect(view.getUint16(34, true)).toBe(16)
      expect(view.getUint32(40, true)).toBe(FRAMES * 4)
      for (const i of [0, 17, 500, FRAMES - 1]) {
        for (const channel of [0, 1]) {
          const sample = view.getInt16(44 + (i * 2 + channel) * 2, true) / 0x7fff
          expect(sample).toBeCloseTo(Math.fround(Math.fround(mix(i, channel)) * gain), 3)
        }
      }
    }
  })

  it('Desfazer tira as duas faixas de uma vez; Refazer devolve as duas', async () => {
    fakeApp()
    openSeparation('c1')
    await startSeparation(deps())
    const store = useProjectStore.getState()
    expect(store.undo()).toBe('Separar voz de “Hino”')
    expect(names()).toEqual(['Hino', 'Encerramento'])
    expect(useProjectStore.getState().redo()).toBe('Separar voz de “Hino”')
    expect(names()).toEqual(['Hino', 'Hino (instrumental)', 'Hino (voz)', 'Encerramento'])
  })
})

describe('separação de voz: quando pode e quando cancela', () => {
  it('entrar no ao vivo no meio cancela: avisa o app, solta o buffer e não cria nada', async () => {
    fakeApp({ hold: true })
    openSeparation('c1')
    const run = startSeparation(deps())
    await vi.waitFor(() => expect(useStemSeparation.getState().phase).toBe('separating'))
    expect(isSeparating()).toBe(true)
    useUiStore.getState().setMode('live')
    await run
    expect(useStemSeparation.getState().phase).toBe('idle')
    expect(sentTypes().at(-1)).toBe('stagecue:separate:cancel')
    expect(host.released).toHaveLength(1)
    expect(useUiStore.getState().toasts[0]).toMatchObject({ level: 'warning', message: 'Separação cancelada: o modo ao vivo entrou.' })
    expect(names()).toEqual(['Hino', 'Encerramento'])
    expect(imported).toHaveLength(0)
  })

  it('começar a tocar cancela na hora (a CPU fica para o som)', async () => {
    fakeApp({ hold: true })
    openSeparation('c1')
    const run = startSeparation(deps())
    await vi.waitFor(() => expect(useStemSeparation.getState().phase).toBe('separating'))
    setActive(1)
    await run
    expect(sentTypes().at(-1)).toBe('stagecue:separate:cancel')
    expect(useUiStore.getState().toasts[0]?.message).toBe('Separação cancelada: começou a tocar um som.')
    expect(names()).toEqual(['Hino', 'Encerramento'])
  })

  it('Cancelar do operador: volta ao normal, sem aviso', async () => {
    fakeApp({ hold: true })
    openSeparation('c1')
    const run = startSeparation(deps())
    await vi.waitFor(() => expect(useStemSeparation.getState().phase).toBe('separating'))
    closeSeparation() // Esc / clique fora: não para a separação
    expect(useStemSeparation.getState().phase).toBe('separating')
    cancelSeparation()
    await run
    expect(useStemSeparation.getState().phase).toBe('idle')
    expect(useUiStore.getState().toasts).toEqual([])
    expect(host.released).toHaveLength(1)
  })

  it('com som tocando não começa (nem fala com o app)', async () => {
    openSeparation('c1')
    setActive(1)
    await startSeparation(deps())
    expect(useStemSeparation.getState()).toMatchObject({ phase: 'error', error: 'Pare o som para separar (nada pode estar tocando)' })
    expect(host.sent).toEqual([])
  })

  it('no navegador (sem o app) não roda', async () => {
    openSeparation('c1')
    await startSeparation(deps({ host: null }))
    expect(useStemSeparation.getState()).toMatchObject({ phase: 'error', error: 'Disponível no app de Windows' })
  })
})

describe('separação de voz: recusas e erros com frase clara', () => {
  it('faixa com mais de 15 min é recusada antes de decodificar', async () => {
    const decode = vi.fn(decodeOf(FRAMES))
    useProjectStore.setState((s) => ({ assets: { ...s.assets, a1: { ...s.assets.a1, duration: 16 * 60 } } }))
    openSeparation('c1')
    await startSeparation(deps({ decode }))
    expect(useStemSeparation.getState()).toMatchObject({ phase: 'error', error: 'Não dá para separar faixas com mais de 15 minutos.' })
    expect(decode).not.toHaveBeenCalled()
    expect(host.sent).toEqual([])
  })

  it('duração desconhecida é recusada', async () => {
    useProjectStore.setState((s) => ({ assets: { ...s.assets, a1: { ...s.assets.a1, duration: 0 } } }))
    openSeparation('c1')
    await startSeparation(deps())
    expect(useStemSeparation.getState().error).toBe('Não dá para separar: a duração deste áudio é desconhecida.')
  })

  it('áudio que decodifica mais longo que o limite (duração errada no arquivo) também é recusado', async () => {
    openSeparation('c1')
    await startSeparation(deps({ decode: decodeOf((15 * 60 + 1) * 44100) }))
    expect(useStemSeparation.getState().error).toBe('Não dá para separar faixas com mais de 15 minutos.')
    expect(host.sent).toEqual([])
  })

  it('erro do app vira a frase dele na janela; nada é criado', async () => {
    host.post = (message: object) => {
      host.sent.push(message)
      const m = message as Sent
      if (m.type === 'stagecue:separate:start') {
        setTimeout(() => host.emit({ type: 'stagecue:separate:error', id: m.id, message: 'Memória insuficiente para separar esta faixa.' }), 0)
      }
    }
    openSeparation('c1')
    await startSeparation(deps())
    expect(useStemSeparation.getState()).toMatchObject({ phase: 'error', error: 'Memória insuficiente para separar esta faixa.' })
    expect(names()).toEqual(['Hino', 'Encerramento'])
    closeSeparation()
    expect(useStemSeparation.getState().phase).toBe('idle')
  })

  it('app que não responde: desiste no prazo e avisa o app para parar', async () => {
    openSeparation('c1')
    await startSeparation(deps({ hostTimeoutMs: 30 }))
    expect(useStemSeparation.getState().error).toBe('O app parou de responder à separação. Tente de novo.')
    expect(sentTypes()).toEqual(['stagecue:separate:start', 'stagecue:separate:cancel'])
  })

  it('áudio que não decodifica: frase clara, sem pedir nada ao app', async () => {
    openSeparation('c1')
    await startSeparation(deps({ decode: async () => Promise.reject(new Error('EncodingError')) }))
    expect(useStemSeparation.getState().error).toBe('Não foi possível ler o áudio desta faixa.')
    expect(host.sent).toEqual([])
  })
})

describe('separação de voz: pico dos áudios separados', () => {
  it('nada passa de 0 dBFS: os dois áudios descem juntos o necessário e somados continuam a mistura', () => {
    const instrumentalL = Float32Array.from([0.5, -1.04, 0.2])
    const instrumentalR = Float32Array.from([0.1, 0.3, -0.2])
    const vocalL = Float32Array.from([0.4, 0.05, -0.1])
    const vocalR = Float32Array.from([-0.3, 0.2, 0.6])
    const mixBefore = instrumentalL.map((v, i) => v + vocalL[i])
    const factor = guardStemPeaks([instrumentalL, instrumentalR, vocalL, vocalR])
    expect(factor).toBeCloseTo(STEM_PEAK_CEILING / 1.04, 6)
    const peak = Math.max(...[instrumentalL, instrumentalR, vocalL, vocalR].flatMap((p) => Array.from(p, Math.abs)))
    expect(peak).toBeLessThanOrEqual(STEM_PEAK_CEILING + 1e-6)
    instrumentalL.forEach((v, i) => expect(v + vocalL[i]).toBeCloseTo(mixBefore[i] * factor, 6))
  })

  it('abaixo do teto, nada muda', () => {
    const plane = Float32Array.from([0.9, -0.5])
    expect(guardStemPeaks([plane])).toBe(1)
    expect(Array.from(plane)).toEqual([Math.fround(0.9), -0.5])
  })
})
