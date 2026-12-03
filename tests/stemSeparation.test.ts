import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createProject } from '../src/domain/defaults'
import type { AssetMeta, Cue } from '../src/domain/types'
import { slicePacer } from '../src/lib/pacer'
import { planeView } from '../src/services/separationProtocol'
import type { StereoSource } from '../src/services/stemDecode'
import {
  STEM_PEAK_CEILING,
  cancelSeparation,
  closeSeparation,
  isSeparating,
  measureStemPeak,
  openSeparation,
  startSeparation,
  stemPeakGain,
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
 * App de mentira: entrega o buffer, "separa" (instrumental = `gain` × mistura; voz = o resto), manda o
 * progresso e o fim. Com `hold`, para depois do primeiro trecho e só responde ao cancelar. Devolve
 * onde fica o buffer entregue (para conferir que a gravação não mexe nele).
 */
function fakeApp({ hold = false, segments = 3, gain = 0.75 } = {}): { buffer: ArrayBuffer | null } {
  const given: { buffer: ArrayBuffer | null } = { buffer: null }
  let frames = 0
  const original = host.post.bind(host)
  host.post = (message: object) => {
    original(message)
    const m = message as Sent
    const later = (fn: () => void): void => void setTimeout(fn, 0)
    if (m.type === 'stagecue:separate:start') {
      frames = m.frames ?? 0
      later(() => (given.buffer = host.give(m.id, frames)))
    }
    if (m.type === 'stagecue:separate:cancel') later(() => host.emit({ type: 'stagecue:separate:canceled', id: m.id }))
    if (m.type !== 'stagecue:separate:input-ready' || !given.buffer) return
    const shared = given.buffer
    later(() => {
      host.emit({ type: 'stagecue:separate:progress', id: m.id, done: 0, total: segments })
      host.emit({ type: 'stagecue:separate:progress', id: m.id, done: 1, total: segments })
      if (hold) return
      for (const channel of [0, 1]) {
        const plane = planeView(shared, frames, channel)
        const vocal = planeView(shared, frames, channel + 2)
        for (let i = 0; i < frames; i++) {
          vocal[i] = plane[i] * (1 - gain)
          plane[i] = plane[i] * gain
        }
      }
      for (let done = 2; done <= segments; done++) host.emit({ type: 'stagecue:separate:progress', id: m.id, done, total: segments })
      host.emit({ type: 'stagecue:separate:done', id: m.id, frames })
    })
  }
  return given
}

/** Amostras de 16 bits de um canal de um WAV estéreo, de volta para −1…1. */
async function wavChannel(blob: Blob, channel: number): Promise<number[]> {
  const view = new DataView(await blob.arrayBuffer())
  const frames = view.getUint32(40, true) / 4
  return Array.from({ length: frames }, (_, i) => view.getInt16(44 + (i * 2 + channel) * 2, true) / 0x7fff)
}

/** Faixa original com "Emendar na próxima" (ligada, e a de repetir como pedida). */
function emendOriginal(loop = false): void {
  useProjectStore.setState((s) => ({
    project: s.project && {
      ...s.project,
      cues: s.project.cues.map((cue) => (cue.id === 'c1' ? { ...cue, autoFollow: true, autoFollowSeconds: 5, loop } : cue)),
    },
  }))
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

  it('as faixas novas nascem sem "Emendar na próxima"; a original continua emendando e o aviso diz que agora é no instrumental', async () => {
    emendOriginal()
    fakeApp()
    openSeparation('c1')
    await startSeparation(deps())
    const [first, instrumental, vocal] = useProjectStore.getState().project!.cues
    expect(first).toMatchObject({ id: 'c1', autoFollow: true, autoFollowSeconds: 5 }) // a original não muda
    expect([instrumental.autoFollow, vocal.autoFollow]).toEqual([false, false])
    expect(useUiStore.getState().toasts).toHaveLength(1)
    const toast = useUiStore.getState().toasts[0]
    expect(toast).toMatchObject({ level: 'warning', sticky: true }) // fica até o operador dispensar
    expect(toast.message).toContain('“Hino” emenda na próxima e agora vai emendar em “Hino (instrumental)”')
    expect(toast.message).toContain('Confira a ordem do roteiro.')
  })

  it('original que emenda, mas repete: a emenda não vale e o aviso é o de sempre', async () => {
    emendOriginal(true)
    fakeApp()
    openSeparation('c1')
    await startSeparation(deps())
    expect(useUiStore.getState().toasts[0]).toMatchObject({ level: 'info' })
    expect(useUiStore.getState().toasts[0].message).not.toContain('emenda')
  })
})

describe('separação de voz: gravação em fatias', () => {
  it('o teto do pico vale nos WAV gravados, os dois descem juntos e o buffer compartilhado não muda', async () => {
    const given = fakeApp({ gain: 2.5 }) // instrumental = 2,5 × mistura: pico de 1,25
    openSeparation('c1')
    await startSeparation(deps())
    const stem = (i: number, c: number): number => Math.abs(Math.fround(Math.fround(mix(i, c)) * 2.5))
    const peak = Math.max(...Array.from({ length: FRAMES }, (_, i) => Math.max(stem(i, 0), stem(i, 1))))
    expect(peak).toBeGreaterThan(1)
    const gain = STEM_PEAK_CEILING / peak
    let loudest = 0
    for (const channel of [0, 1]) {
      const [instrumental, vocal] = await Promise.all([wavChannel(imported[0].blob, channel), wavChannel(imported[1].blob, channel)])
      loudest = Math.max(loudest, ...instrumental.map(Math.abs), ...vocal.map(Math.abs))
      instrumental.forEach((sample, i) => expect(sample + vocal[i]).toBeCloseTo(Math.fround(mix(i, channel)) * gain, 3))
    }
    expect(loudest).toBeLessThanOrEqual(STEM_PEAK_CEILING + 1e-4) // nada passa do teto…
    expect(loudest).toBeGreaterThan(STEM_PEAK_CEILING - 1e-3) // …e desce só o necessário
    // A página só leu o buffer compartilhado: o instrumental continua lá com o pico de antes.
    const planes = [0, 1].map((plane) => Array.from(planeView(given.buffer!, FRAMES, plane), Math.abs))
    expect(Math.max(...planes.flat())).toBe(peak)
  })

  it('cancelar no meio da gravação para entre as fatias e não cria nada', async () => {
    const frames = 50_000 // mais de uma fatia
    fakeApp()
    const off = useStemSeparation.subscribe((s) => {
      if (s.phase === 'saving') cancelSeparation()
    })
    openSeparation('c1')
    await startSeparation(deps({ decode: decodeOf(frames) }))
    off()
    expect(useStemSeparation.getState().phase).toBe('idle')
    expect(imported).toHaveLength(0)
    expect(names()).toEqual(['Hino', 'Encerramento'])
    expect(host.released).toHaveLength(1)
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
  const never = async (): Promise<void> => undefined

  it('o pico é a maior |amostra| dos quatro planos; os planos só são lidos', async () => {
    const planes = [Float32Array.from([0.5, -1.04, 0.2]), Float32Array.from([0.1, 0.3, -0.2]), Float32Array.from([0.4, Number.NaN, 0.6])]
    const before = planes.map((plane) => Array.from(plane))
    expect(await measureStemPeak(planes, never)).toBe(Math.fround(1.04))
    expect(planes.map((plane) => Array.from(plane))).toEqual(before)
  })

  it('passou do teto: o fator traz o pico exatamente para ele; abaixo (ou sem pico), nada muda', () => {
    expect(stemPeakGain(1.04)).toBeCloseTo(STEM_PEAK_CEILING / 1.04, 12)
    expect(1.04 * stemPeakGain(1.04)).toBeCloseTo(STEM_PEAK_CEILING, 12)
    expect(stemPeakGain(STEM_PEAK_CEILING)).toBe(1)
    expect(stemPeakGain(0.5)).toBe(1)
    expect(stemPeakGain(0)).toBe(1)
    expect(stemPeakGain(Number.NaN)).toBe(1)
  })

  it('mede em blocos, com a pausa entre eles; pausa que rejeita (cancelado) para a medição', async () => {
    const plane = new Float32Array(40_000)
    plane[39_999] = -0.75
    const pause = vi.fn(never)
    expect(await measureStemPeak([plane, plane], pause)).toBe(0.75)
    expect(pause).toHaveBeenCalledTimes(2) // 3 blocos de 16 384 quadros
    const stop = new Error('cancelado')
    await expect(measureStemPeak([plane], () => Promise.reject(stop))).rejects.toBe(stop)
  })
})

describe('separação de voz: pausa entre as fatias', () => {
  it('cancelado: rejeita com o motivo do cancelamento', async () => {
    const controller = new AbortController()
    const reason = new Error('o modo ao vivo entrou')
    controller.abort(reason)
    await expect(slicePacer(controller.signal)()).rejects.toBe(reason)
  })

  it('dentro do tempo da fatia, segue direto; passado ele, cede a vez (espera uma volta da fila da página)', async () => {
    const signal = new AbortController().signal
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
    let quick = false
    void slicePacer(signal, Number.POSITIVE_INFINITY)().then(() => (quick = true))
    await flush()
    expect(quick).toBe(true)
    let yielded = false
    const pause = slicePacer(signal, 0)().then(() => (yielded = true))
    await flush()
    expect(yielded).toBe(false) // só volta depois de uma tarefa da fila, não no mesmo instante
    await pause
    expect(yielded).toBe(true)
  })

  it('cancelado enquanto cedia a vez: rejeita ao voltar', async () => {
    const controller = new AbortController()
    const reason = new Error('começou a tocar um som')
    const pause = slicePacer(controller.signal, 0)()
    controller.abort(reason)
    await expect(pause).rejects.toBe(reason)
  })
})
