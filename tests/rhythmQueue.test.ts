import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { DEFAULT_SETTINGS, createCue, createPad, createProject } from '../src/domain/defaults'
import { createList } from '../src/domain/lists'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import type { AssetLoudness, AssetRecord, AssetRhythm, AssetWaveform, Cue } from '../src/domain/types'
import { getAsset, putAsset, saveAssetRhythm, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb, getKv, setKv } from '../src/persistence/db'
import { BeatHostError, type BeatModelRunner } from '../src/services/beatModelHost'
import { useLoudnessQueue } from '../src/services/loudnessQueue'
import {
  needsRhythm,
  prioritizeRhythm,
  rhythmTargets,
  smartFollowing,
  startRhythmQueue,
  useRhythmQueue,
  type RhythmQueueOptions,
} from '../src/services/rhythmQueue'
import { HostSilentError } from '../src/services/separationHost'
import { useStemSeparation } from '../src/services/stemSeparation'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { cfg } from './fakeInputAudio'

const engine = AudioEngine.get()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const LOUDNESS: AssetLoudness = { status: 'measured', lufs: -14, peak: -1 }
const SHAPE: AssetWaveform = { duration: 60, peak: new Uint8Array(1200), rms: new Uint8Array(1200) }
const FAILED: AssetRhythm = { status: 'failed', version: RHYTHM_VERSION }
const SKIPPED: AssetRhythm = { status: 'skipped', version: RHYTHM_VERSION }

/** Áudio cujo primeiro byte diz quem ele é (a análise de mentira lê o byte); `measured` = volume e forma de onda prontos. */
function record(id: string, byte: number, measured = true): AssetRecord {
  return {
    id,
    projectId: 'p1',
    name: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    size: 1,
    duration: 60,
    createdAt: 1,
    loudness: measured ? LOUDNESS : null,
    waveform: measured ? SHAPE : null,
    blob: new Blob([new Uint8Array([byte])], { type: 'audio/mpeg' }),
  }
}

/** a1–a3 nas faixas do roteiro, a4 num efeito. */
const RECORDS = [record('a1', 1), record('a2', 2), record('a3', 3), record('a4', 4)]
const rhythmOf = (byte: number): AssetRhythm => ({
  status: 'analyzed',
  version: RHYTHM_VERSION,
  beats: Float32Array.of(byte, byte + 0.5),
  downbeats: Float32Array.of(byte),
  strength: Uint8Array.of(200, 180),
})

const smart = (id: string, assetId: string | null, extra: Partial<Cue> = {}): Cue =>
  createCue({ id, name: id, assetId, autoFollow: true, smartFollow: true, ...extra })
const plain = (id: string, assetId: string | null, extra: Partial<Cue> = {}): Cue => createCue({ id, name: id, assetId, ...extra })

/** Quem a análise de mentira analisou, na ordem. */
let order: string[] = []
let active = 0
let stop: () => void = () => undefined

const idOf = async (blob: Blob): Promise<string> => `a${new Uint8Array(await blob.arrayBuffer())[0]}`
const fakeAnalyze: RhythmQueueOptions['analyze'] = async (blob) => {
  const id = await idOf(blob)
  order.push(id)
  return rhythmOf(Number(id.slice(1)))
}
/** O modelo nunca roda aqui: a análise de mentira responde sozinha. */
const fakeModel: BeatModelRunner = () => Promise.reject(new Error('modelo de mentira'))
/** Análise que só termina se for largada (rejeita com o motivo, como a de verdade). */
const untilAborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))

function setActive(count: number): void {
  active = count
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, activeCount: count } })
}

/** Microfone da mesa ligado: aberto (sem o Cortar) também é som ao vivo. */
function setMic(open: boolean): void {
  const channel = { ...cfg('m', 'mic'), connection: 'ok' as const, cut: !open, error: null, deviceChannels: null }
  const inputs = { channels: [channel], devices: [], labelsAvailable: true }
  vi.spyOn(engine.inputs, 'snapshot', 'get').mockReturnValue(inputs)
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, inputs } })
}

const start = (analyze: RhythmQueueOptions['analyze'] = fakeAnalyze): void => {
  stop = startRhythmQueue({ analyze, runModel: fakeModel, quietMs: 5, gapMs: 1 })
}

const storedRhythm = async (id: string): Promise<AssetRhythm | null> => {
  const stored = await getAsset(id)
  return stored ? (toAssetMeta(stored).rhythm ?? null) : null
}

/** Troca os registros do banco e do evento aberto (para montar cenários). */
async function useRecords(records: AssetRecord[]): Promise<void> {
  for (const item of records) await putAsset(item)
  useProjectStore.setState({ assets: Object.fromEntries(records.map((r) => [r.id, toAssetMeta(r)])) })
}

/** Liga a troca inteligente também numa faixa (o roteiro do evento aberto muda). */
function turnOnSmart(cueId: string): void {
  const project = useProjectStore.getState().project
  if (!project) throw new Error('sem evento')
  const cues = project.cues.map((cue) => (cue.id === cueId ? { ...cue, autoFollow: true, smartFollow: true } : cue))
  useProjectStore.setState({ project: { ...project, cues } })
}

beforeEach(async () => {
  order = []
  setActive(0)
  vi.spyOn(engine, 'getActiveCount').mockImplementation(() => active)
  useLoudnessQueue.setState({ current: null, failed: {}, priority: null })
  useRhythmQueue.setState({ current: null, failed: {}, unavailable: null, priority: [] })
  useStemSeparation.setState({ phase: 'idle' })
  const project = createProject('Formatura')
  // Só "Entrada" troca de forma inteligente: as batidas dela e as do "Hino", a próxima.
  project.cues.push(smart('c1', 'a1'), plain('c2', 'a2'), plain('c3', 'a3'))
  project.pads.push(createPad('A', 0, { name: 'Sino', assetId: 'a4' }))
  for (const item of RECORDS) await putAsset(item)
  useProjectStore.setState({ project, assets: Object.fromEntries(RECORDS.map((r) => [r.id, toAssetMeta(r)])) })
})

afterEach(async () => {
  stop()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useProjectStore.setState({ project: null, assets: {} })
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('fila de ritmo: o que entra', () => {
  it('alvos: as faixas com a troca inteligente (emendar ligado, sem repetir) e a próxima de cada, na ordem, sem repetir', () => {
    const assets = Object.fromEntries(['a1', 'a2', 'a3', 'a4', 'a5'].map((id, i) => [id, toAssetMeta(record(id, i + 1))]))
    expect(rhythmTargets([smart('c1', 'a1'), plain('c2', 'a2'), plain('c3', 'a3')], assets, DEFAULT_SETTINGS)).toEqual(['a1', 'a2'])
    // Opção desligada, sem "Emendar na próxima" ou com "Repetir": nada.
    const off = [plain('c1', 'a1', { autoFollow: true }), smart('c2', 'a2', { autoFollow: false }), smart('c3', 'a3', { loop: true }), plain('c4', 'a4')]
    expect(rhythmTargets(off, assets, DEFAULT_SETTINGS)).toEqual([])
    // Sem repetir: c3 traz a3 e a próxima dele (a1, que já está).
    expect(rhythmTargets([smart('c1', 'a1'), plain('c2', 'a2'), smart('c3', 'a3'), plain('c4', 'a1')], assets, DEFAULT_SETTINGS)).toEqual(['a1', 'a2', 'a3'])
    // A última faixa não tem próxima.
    expect(rhythmTargets([plain('c1', 'a1'), smart('c2', 'a2')], assets, DEFAULT_SETTINGS)).toEqual(['a2'])
  })

  it('com a chave do roteiro ligada, valem as faixas sem emenda própria; sem a troca inteligente do roteiro, nenhuma', () => {
    const assets = Object.fromEntries(['a1', 'a2', 'a3'].map((id, i) => [id, toAssetMeta(record(id, i + 1))]))
    const cues = [plain('c1', 'a1'), plain('c2', 'a2'), plain('c3', 'a3')]
    const on = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceSmartFollow: true }
    expect(rhythmTargets(cues, assets, on)).toEqual(['a1', 'a2', 'a3'])
    expect(rhythmTargets(cues, assets, { ...on, sequenceSmartFollow: false })).toEqual([])
    // "Repetir" da faixa continua valendo mais que o roteiro.
    expect(rhythmTargets([plain('c1', 'a1', { loop: true }), plain('c2', null)], assets, on)).toEqual([])
  })

  it('troca inteligente e análise de ritmo seguem a sequência da lista da faixa', () => {
    const assets = Object.fromEntries(['a1', 'a2', 'a3', 'a4'].map((id, i) => [id, toAssetMeta(record(id, i + 1))]))
    const entrada = createList('Entrada')
    const festa = createList('Festa', { sequenceFollow: true, sequenceSmartFollow: true })
    const cues = [
      plain('c1', 'a1', { listId: entrada.id }),
      plain('c2', 'a2', { listId: entrada.id }),
      plain('c3', 'a3', { listId: festa.id }),
      plain('c4', 'a4', { listId: festa.id }),
    ]
    expect(rhythmTargets(cues, assets, [entrada, festa])).toEqual(['a3', 'a4'])
    expect(smartFollowing(cues[0], entrada)).toBe(false)
    expect(smartFollowing(cues[2], festa)).toBe(true)
  })

  it('faixa sem áudio (ou com o áudio fora do evento) fica fora; a próxima dela, com áudio, entra', () => {
    const assets = Object.fromEntries(['a1', 'a2', 'a3'].map((id, i) => [id, toAssetMeta(record(id, i + 1))]))
    const cues = [smart('c1', null), plain('c2', 'a2'), smart('c3', 'a3'), plain('c4', null), smart('c5', 'sumiu'), plain('c6', 'a1')]
    expect(rhythmTargets(cues, assets, DEFAULT_SETTINGS)).toEqual(['a2', 'a3', 'a1'])
  })

  it('precisa de ritmo: sem ritmo e com o volume e a forma de onda prontos (a fila de medição vai primeiro)', () => {
    const ready = toAssetMeta(record('a1', 1))
    expect(ready.rhythm).toBeNull()
    expect(needsRhythm(ready)).toBe(true)
    expect(needsRhythm({ ...ready, rhythm: undefined })).toBe(true)
    expect(needsRhythm({ ...ready, rhythm: rhythmOf(1) })).toBe(false)
    expect(needsRhythm({ ...ready, rhythm: { status: 'skipped', version: RHYTHM_VERSION } })).toBe(false)
    expect(needsRhythm({ ...ready, rhythm: FAILED })).toBe(false)
    expect(needsRhythm({ ...ready, loudness: null })).toBe(false)
    expect(needsRhythm({ ...ready, waveform: null })).toBe(false)
    // Volume "longo demais" (sem forma de onda): entra na fila, que grava "pulado" sem decodificar.
    expect(needsRhythm({ ...ready, loudness: { status: 'tooLong' }, waveform: null })).toBe(true)
  })
})

describe('fila de ritmo: quando analisa', () => {
  it('analisa as batidas dos alvos na ordem do roteiro; vale na hora no evento aberto e fica gravado com o áudio', async () => {
    start()
    await vi.waitFor(async () => expect(await storedRhythm('a2')).toEqual(rhythmOf(2)))
    expect(order).toEqual(['a1', 'a2'])
    expect(await storedRhythm('a1')).toEqual(rhythmOf(1))
    expect(useProjectStore.getState().assets.a1.rhythm).toEqual(rhythmOf(1))
    expect(useRhythmQueue.getState()).toMatchObject({ current: null, failed: {}, unavailable: null })
    await sleep(30)
    expect(order).toEqual(['a1', 'a2']) // a3 (sem a opção nem antes dela) e o efeito ficam fora
    // A opção ligada em "Hino": a próxima dele (a3) entra na fila.
    turnOnSmart('c2')
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2', 'a3']))
  })

  it('espera a fila de medição: com ela trabalhando não começa, e áudio ainda sem medição fica para depois', async () => {
    await useRecords([record('a1', 1, false), record('a2', 2), record('a3', 3), record('a4', 4)])
    useLoudnessQueue.setState({ current: 'a1' })
    start()
    await sleep(40)
    expect(order).toEqual([])
    useLoudnessQueue.setState({ current: null })
    await vi.waitFor(() => expect(order).toEqual(['a2']))
    await sleep(30)
    expect(order).toEqual(['a2'])
    // A medição de a1 chega ao evento aberto: agora as batidas dele.
    useProjectStore.getState().upsertAsset(toAssetMeta(record('a1', 1)))
    await vi.waitFor(() => expect(order).toEqual(['a2', 'a1']))
  })

  it('a medição começa no meio da análise das batidas: larga na hora e volta quando ela termina', async () => {
    const signals: AbortSignal[] = []
    start(async (blob, duration, signal, runModel) => {
      signals.push(signal)
      if (signals.length === 1) await untilAborted(signal)
      return fakeAnalyze(blob, duration, signal, runModel)
    })
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    useLoudnessQueue.setState({ current: 'a3' })
    expect(signals[0].aborted).toBe(true)
    await sleep(30)
    expect(signals).toHaveLength(1)
    useLoudnessQueue.setState({ current: null })
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
  })

  it('com som tocando ou microfone aberto, não começa; volta com o silêncio', async () => {
    setActive(1)
    start()
    await sleep(40)
    expect(order).toEqual([])
    setActive(0)
    setMic(true)
    await sleep(40)
    expect(order).toEqual([])
    setMic(false)
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
  })

  it('começou a tocar no meio da análise: larga na hora e analisa de novo no silêncio', async () => {
    const signals: AbortSignal[] = []
    start(async (blob, duration, signal, runModel) => {
      signals.push(signal)
      if (signals.length === 1) await untilAborted(signal)
      return fakeAnalyze(blob, duration, signal, runModel)
    })
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    setActive(1)
    expect(signals[0].aborted).toBe(true)
    await sleep(30)
    expect(signals).toHaveLength(1)
    expect(useProjectStore.getState().assets.a1.rhythm).toBeNull()
    setActive(0)
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
  })

  it('separação de voz aberta: não começa; abriu no meio da análise: larga na hora; espera ela fechar', async () => {
    useStemSeparation.setState({ phase: 'confirm' })
    const signals: AbortSignal[] = []
    start(async (blob, duration, signal, runModel) => {
      signals.push(signal)
      if (signals.length === 1) await untilAborted(signal)
      return fakeAnalyze(blob, duration, signal, runModel)
    })
    await sleep(40)
    expect(signals).toEqual([])
    useStemSeparation.setState({ phase: 'idle' })
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    useStemSeparation.setState({ phase: 'decoding' })
    expect(signals[0].aborted).toBe(true)
    useStemSeparation.setState({ phase: 'error' }) // a janela ainda aberta, com o erro
    await sleep(40)
    expect(signals).toHaveLength(1)
    useStemSeparation.setState({ phase: 'idle' })
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
  })

  it('análise que termina com som já tocando: vale na hora, mas só grava no banco quando volta o silêncio', async () => {
    start(async (blob, duration, signal, runModel) => {
      const result = await fakeAnalyze(blob, duration, signal, runModel)
      setActive(1)
      return result
    })
    await vi.waitFor(() => expect(useProjectStore.getState().assets.a1.rhythm).toEqual(rhythmOf(1)))
    await sleep(40)
    expect(await storedRhythm('a1')).toBeNull()
    expect(order).toEqual(['a1'])
    setActive(0)
    await vi.waitFor(async () => expect(await storedRhythm('a1')).toEqual(rhythmOf(1)))
  })

  it('o editor aberto passa na frente (e o pedido sai quando ele fecha); o de um editor antigo não desfaz o novo', async () => {
    const release = prioritizeRhythm(['a2'])
    start()
    await vi.waitFor(() => expect(order).toEqual(['a2', 'a1']))
    release()
    expect(useRhythmQueue.getState().priority).toEqual([])
    const closeOld = prioritizeRhythm(['a1'])
    prioritizeRhythm(['a2', 'a1'])
    closeOld()
    expect(useRhythmQueue.getState().priority).toEqual(['a2', 'a1'])
  })

  it('faixa com o Repetir trecho: as batidas dela entram na fila (alvos: tests/vampRhythm.test.ts)', async () => {
    const project = useProjectStore.getState().project
    if (!project) throw new Error('sem evento')
    useProjectStore.setState({ project: { ...project, cues: project.cues.map((c) => (c.id === 'c3' ? { ...c, vamp: true, vampEnd: 20 } : c)) } })
    prioritizeRhythm(['a3'])
    start()
    await vi.waitFor(() => expect(order).toEqual(['a3', 'a1', 'a2']))
  })

  it('prioridade não analisa o que não é alvo (faixa sem a troca inteligente nem antes dela, efeito)', async () => {
    prioritizeRhythm(['a3', 'a4'])
    start()
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
    await sleep(30)
    expect(order).toEqual(['a1', 'a2'])
  })
})

describe('fila de ritmo: erros do app', () => {
  it('erro fatal (modelo ausente ou danificado): a fila para nesta sessão e a tela fica sabendo por quê', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const calls: string[] = []
    start(async (blob) => {
      calls.push(await idOf(blob))
      throw new BeatHostError('O modelo das batidas não foi encontrado.', { fatal: true })
    })
    await vi.waitFor(() => expect(useRhythmQueue.getState().unavailable).toBe('O modelo das batidas não foi encontrado.'))
    turnOnSmart('c2') // o evento muda: a fila continua parada
    await sleep(40)
    expect(calls).toEqual(['a1'])
    expect(useRhythmQueue.getState().failed).toEqual({})
    expect(useProjectStore.getState().assets.a1.rhythm).toBeNull()
    expect(await getKv('rhythmPending')).toBeUndefined()
  })

  it('erro comum (arquivo ilegível, app calado, falha do modelo): o áudio fica fora nesta sessão e a fila segue', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    turnOnSmart('c2')
    turnOnSmart('c3')
    await useRecords([...RECORDS, record('a5', 5)])
    const project = useProjectStore.getState().project!
    useProjectStore.setState({ project: { ...project, cues: [...project.cues, plain('c4', 'a5')] } })
    start(async (blob, duration, signal, runModel) => {
      const id = await idOf(blob)
      if (id === 'a1') throw new Error('EncodingError')
      if (id === 'a2') throw new HostSilentError()
      if (id === 'a3') throw new BeatHostError('O app não conseguiu analisar as batidas.')
      return fakeAnalyze(blob, duration, signal, runModel)
    })
    await vi.waitFor(() => expect(useProjectStore.getState().assets.a5.rhythm).toEqual(rhythmOf(5)))
    expect(useRhythmQueue.getState()).toMatchObject({ failed: { a1: true, a2: true, a3: true }, unavailable: null })
    expect(useProjectStore.getState().assets.a1.rhythm).toBeNull()
    expect(await storedRhythm('a1')).toBeNull()
    expect(await getKv('rhythmPending')).toBeUndefined()
    // Na próxima sessão, tenta de novo.
    stop()
    useRhythmQueue.setState({ failed: {} })
    start()
    await vi.waitFor(async () => expect(await storedRhythm('a3')).toEqual(rhythmOf(3)))
    expect(order).toEqual(['a5', 'a1', 'a2', 'a3'])
  })

  it('recusa passageira do app (outra análise parando ou a separação ocupada): volta para a fila, sem contar como queda', async () => {
    const marks: unknown[] = []
    let refusals = 0
    start(async (blob, duration, signal, runModel) => {
      marks.push(await getKv('rhythmPending'))
      if (refusals < 2) {
        refusals++
        throw new BeatHostError('Outra análise ou separação em andamento.', { busy: true })
      }
      return fakeAnalyze(blob, duration, signal, runModel)
    })
    await vi.waitFor(async () => expect(await storedRhythm('a2')).toEqual(rhythmOf(2)))
    expect(order).toEqual(['a1', 'a2'])
    const first = { assetId: 'a1', attempts: 1 }
    expect(marks).toEqual([first, first, first, { assetId: 'a2', attempts: 1 }])
    expect(useRhythmQueue.getState()).toMatchObject({ failed: {}, unavailable: null })
  })
})

/**
 * Análise de mentira que anota a trava vista no banco e "derruba o app" nos áudios de `crashOn`: a
 * análise deles nunca termina (a página caiu: nada mais roda naquela sessão, nem a limpeza da trava).
 */
const crashingAnalyze =
  (crashOn: readonly string[], marks: unknown[]): RhythmQueueOptions['analyze'] =>
  async (blob, duration, signal, runModel) => {
    marks.push(await getKv('rhythmPending'))
    const id = await idOf(blob)
    if (!crashOn.includes(id)) return fakeAnalyze(blob, duration, signal, runModel)
    order.push(id)
    return new Promise<AssetRhythm>(() => undefined)
  }

/** Uma abertura do app que cai no meio da análise: desliga a fila com a análise ainda pendurada. */
async function crashedSession(crashOn: readonly string[], marks: unknown[]): Promise<void> {
  const before = marks.length
  start(crashingAnalyze(crashOn, marks))
  await vi.waitFor(() => expect(marks).toHaveLength(before + 1))
  stop()
}

describe('fila de ritmo: trava contra queda', () => {
  it('marca a análise no banco antes de decodificar e limpa ao terminar; uma queda isolada não condena o áudio', async () => {
    const marks: unknown[] = []
    await crashedSession(['a1'], marks)
    expect(await getKv('rhythmPending')).toEqual({ assetId: 'a1', attempts: 1 })
    start(crashingAnalyze([], marks)) // reaberto: desta vez o arquivo passa
    await vi.waitFor(async () => expect(await storedRhythm('a2')).toEqual(rhythmOf(2)))
    expect(marks.slice(1)).toEqual([
      { assetId: 'a1', attempts: 2 },
      { assetId: 'a2', attempts: 1 },
    ])
    expect(await storedRhythm('a1')).toEqual(rhythmOf(1))
    expect(await getKv('rhythmPending')).toBeUndefined()
  })

  it('o app caiu duas vezes seguidas no mesmo áudio: na abertura seguinte ele fica "falhou" (gravado) e a fila segue', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const marks: unknown[] = []
    await crashedSession(['a1'], marks)
    await crashedSession(['a1'], marks)
    expect(await getKv('rhythmPending')).toEqual({ assetId: 'a1', attempts: 2 })
    start(crashingAnalyze(['a1'], marks)) // 3ª abertura: a1 nem é decodificado
    await vi.waitFor(async () => expect(await storedRhythm('a2')).toEqual(rhythmOf(2)))
    expect(order).toEqual(['a1', 'a1', 'a2'])
    expect(await storedRhythm('a1')).toEqual(FAILED)
    expect(useProjectStore.getState().assets.a1.rhythm).toEqual(FAILED)
    expect(await getKv('rhythmPending')).toBeUndefined()
  })

  it('a 2ª queda vale ao abrir, mesmo que o áudio não seja mais alvo: ele já fica "falhou" no banco', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await setKv('rhythmPending', { assetId: 'a3', attempts: 2 }) // a opção foi desligada depois das quedas
    start()
    await vi.waitFor(async () => expect(await storedRhythm('a3')).toEqual(FAILED))
    expect(useProjectStore.getState().assets.a3.rhythm).toEqual(FAILED)
    expect(await getKv('rhythmPending')).toBeUndefined()
    await vi.waitFor(async () => expect(await storedRhythm('a2')).toEqual(rhythmOf(2)))
    expect(order).toEqual(['a1', 'a2'])
  })

  it('áudio com volume tooLong recebe ritmo skipped sem decodificar', async () => {
    // a1 derrubou a medição duas vezes (ou é longo demais): volume "tooLong", sem forma de onda. a2 já
    // tem as batidas; a trava antiga de a3 intacta mostra que a de a1 nem foi marcada.
    const tooLong = { ...record('a1', 1), loudness: { status: 'tooLong' as const }, waveform: null }
    await useRecords([tooLong, { ...record('a2', 2), rhythm: rhythmOf(2) }, record('a3', 3), record('a4', 4)])
    await saveAssetRhythm('a2', rhythmOf(2))
    await setKv('rhythmPending', { assetId: 'a3', attempts: 1 })
    const analyze = vi.fn(fakeAnalyze)
    start(analyze)
    await vi.waitFor(async () => expect(await storedRhythm('a1')).toEqual(SKIPPED))
    expect(useProjectStore.getState().assets.a1.rhythm).toEqual(SKIPPED)
    expect(analyze).not.toHaveBeenCalled()
    expect(await getKv('rhythmPending')).toEqual({ assetId: 'a3', attempts: 1 })
  })

  it('a trava da medição do volume não conta aqui, e trava estranha no banco é ignorada', async () => {
    await setKv('analysisPending', { assetId: 'a1', attempts: 2 })
    await setKv('rhythmPending', { assetId: 'a1', attempts: 'muitas' })
    start()
    await vi.waitFor(async () => expect(await storedRhythm('a2')).toEqual(rhythmOf(2)))
    expect(await storedRhythm('a1')).toEqual(rhythmOf(1))
  })
})

describe('fila de ritmo: onde liga', () => {
  it('no navegador, não liga: a tela diz que é só no app de Windows', async () => {
    const analyze = vi.fn(fakeAnalyze)
    stop = startRhythmQueue({ analyze, quietMs: 5, gapMs: 1 })
    await sleep(40)
    expect(analyze).not.toHaveBeenCalled()
    expect(useRhythmQueue.getState().unavailable).toBe('Disponível no app de Windows')
  })

  it('no app com o WebView2 Runtime antigo (sem buffers compartilhados), também não: pede para atualizar', async () => {
    vi.stubGlobal('window', {
      chrome: { webview: { postMessage: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined } },
    })
    const analyze = vi.fn(fakeAnalyze)
    stop = startRhythmQueue({ analyze, quietMs: 5, gapMs: 1 })
    await sleep(40)
    expect(analyze).not.toHaveBeenCalled()
    expect(useRhythmQueue.getState().unavailable).toBe('Atualize o WebView2 Runtime para usar a troca inteligente')
  })
})
