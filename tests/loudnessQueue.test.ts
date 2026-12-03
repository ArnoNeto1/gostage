import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import type { AssetAnalysis, AssetLoudness, AssetRecord, AssetWaveform } from '../src/domain/types'
import { getAsset, putAsset, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { prioritizeAnalysis, startLoudnessQueue, useLoudnessQueue, type LoudnessQueueOptions } from '../src/services/loudnessQueue'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const engine = AudioEngine.get()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Áudio cujo primeiro byte diz quem ele é (a análise de mentira lê o byte). */
function record(id: string, byte: number): AssetRecord {
  return {
    id,
    projectId: 'p1',
    name: `${id}.mp3`,
    mimeType: 'audio/mpeg',
    size: 1,
    duration: 60,
    createdAt: 1,
    loudness: null,
    blob: new Blob([new Uint8Array([byte])], { type: 'audio/mpeg' }),
  }
}

const RECORDS = [record('a1', 1), record('a2', 2), record('pad', 3)]
const measured = (byte: number): AssetLoudness => ({ status: 'measured', lufs: -10 - byte, peak: -1 })
/** Forma de onda de mentira: 1200 bins (60 s) com o byte do áudio. */
const shapeOf = (byte: number): AssetWaveform => ({
  duration: 60,
  peak: new Uint8Array(1200).fill(byte),
  rms: new Uint8Array(1200).fill(byte),
})

/** Quem a análise de mentira analisou, na ordem. */
let order: string[] = []
let active = 0
let stop: () => void = () => undefined

const idOf = async (blob: Blob): Promise<string> => `a${new Uint8Array(await blob.arrayBuffer())[0]}`
const fakeAnalyze = async (blob: Blob): Promise<AssetAnalysis> => {
  const id = await idOf(blob)
  order.push(id)
  const byte = Number(id.slice(1))
  return { loudness: measured(byte), waveform: shapeOf(byte) }
}

/** Som tocando (faixa, efeito ou prévia): o motor conta e o espelho dele avisa a interface. */
function setActive(count: number): void {
  active = count
  const snapshot = usePlaybackStore.getState().engine
  usePlaybackStore.setState({ engine: { ...snapshot, activeCount: count } })
}

const start = (analyze: LoudnessQueueOptions['analyze'] = fakeAnalyze): void => {
  stop = startLoudnessQueue({ analyze, quietMs: 5, gapMs: 1 })
}

const storedLoudness = async (id: string): Promise<AssetLoudness | null> => {
  const stored = await getAsset(id)
  return stored ? toAssetMeta(stored).loudness : null
}

const storedWaveform = async (id: string): Promise<AssetWaveform | null> => {
  const stored = await getAsset(id)
  return stored ? (toAssetMeta(stored).waveform ?? null) : null
}

/** Troca os registros do banco e do evento aberto (para montar cenários). */
async function useRecords(records: AssetRecord[]): Promise<void> {
  for (const item of records) await putAsset(item)
  useProjectStore.setState({ assets: Object.fromEntries(records.map((r) => [r.id, toAssetMeta(r)])) })
}

beforeEach(async () => {
  order = []
  setActive(0)
  vi.spyOn(engine, 'getActiveCount').mockImplementation(() => active)
  useUiStore.setState({ mode: 'edit' })
  useLoudnessQueue.setState({ current: null, failed: {}, priority: null })
  const project = createProject('Formatura')
  project.cues.push(createCue({ id: 'c1', name: 'Entrada', assetId: 'a1' }), createCue({ id: 'c2', name: 'Hino', assetId: 'a2' }))
  project.pads.push(createPad('A', 0, { name: 'Sino', assetId: 'pad' }))
  for (const item of RECORDS) {
    await putAsset(item)
    engine.registry.setBlob(item.id, item.blob, item.duration)
  }
  useProjectStore.setState({ project, assets: Object.fromEntries(RECORDS.map((r) => [r.id, toAssetMeta(r)])) })
})

afterEach(async () => {
  stop()
  vi.restoreAllMocks()
  engine.registry.clear()
  useProjectStore.setState({ project: null, assets: {} })
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('fila de medição do volume', () => {
  it('mede as faixas do roteiro na ordem (efeitos não), grava com o áudio e vale na hora no evento aberto', async () => {
    start()
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(order).toEqual(['a1', 'a2'])
    expect(await storedLoudness('a1')).toEqual(measured(1))
    expect(useProjectStore.getState().assets.a1.loudness).toEqual(measured(1))
    expect(engine.registry.levelingGain('a1')).not.toBe(1)
    expect(useProjectStore.getState().assets.pad.loudness).toBeNull()
  })

  it('com som tocando ou no ao vivo, não começa; retoma quando volta o silêncio no modo edição', async () => {
    setActive(1)
    start()
    await sleep(40)
    expect(order).toEqual([])
    useUiStore.setState({ mode: 'live' })
    setActive(0)
    await sleep(40)
    expect(order).toEqual([])
    useUiStore.setState({ mode: 'edit' })
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
  })

  it('começou a tocar no meio da medição: larga na hora (solta a memória) e mede de novo depois', async () => {
    const signals: AbortSignal[] = []
    start(async (blob, _duration, signal) => {
      signals.push(signal)
      if (signals.length === 1) {
        // Primeira tentativa: só termina se for largada.
        await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      }
      return fakeAnalyze(blob)
    })
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    setActive(1)
    expect(signals[0].aborted).toBe(true)
    await sleep(40)
    expect(signals).toHaveLength(1)
    expect(useProjectStore.getState().assets.a1.loudness).toBeNull()
    setActive(0)
    await vi.waitFor(() => expect(useProjectStore.getState().assets.a2.loudness).toEqual(measured(2)))
    expect(order).toEqual(['a1', 'a2'])
  })

  it('áudio que não dá para ler não trava a fila: segue para a próxima e o editor fica sabendo', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    start(async (blob) => {
      if ((await idOf(blob)) === 'a1') throw new Error('EncodingError')
      return fakeAnalyze(blob)
    })
    await vi.waitFor(() => expect(useProjectStore.getState().assets.a2.loudness).toEqual(measured(2)))
    expect(useLoudnessQueue.getState().failed).toEqual({ a1: true })
    expect(useProjectStore.getState().assets.a1.loudness).toBeNull()
  })

  it('medição que termina com som já tocando: vale na hora, mas só grava no banco quando volta o silêncio', async () => {
    start(async (blob) => {
      const result = await fakeAnalyze(blob)
      setActive(1)
      return result
    })
    await vi.waitFor(() => expect(useProjectStore.getState().assets.a1.loudness).toEqual(measured(1)))
    await sleep(40)
    expect(await storedLoudness('a1')).toBeNull()
    expect(order).toEqual(['a1'])
    setActive(0)
    await vi.waitFor(async () => expect(await storedLoudness('a1')).toEqual(measured(1)))
  })
})

describe('fila: forma de onda das faixas', () => {
  it('a forma de onda sai da mesma análise do volume: vale na hora no editor e fica gravada com o áudio', async () => {
    start()
    await vi.waitFor(async () => expect(await storedWaveform('a2')).toEqual(shapeOf(2)))
    expect(order).toEqual(['a1', 'a2'])
    expect(useProjectStore.getState().assets.a1.waveform).toEqual(shapeOf(1))
    expect(await storedWaveform('a1')).toEqual(shapeOf(1))
    expect(useProjectStore.getState().assets.pad.waveform).toBeNull() // efeito: forma de onda vem do AudioBuffer
  })

  it('áudio já medido mas sem forma de onda (evento antigo) entra na fila; longo demais não', async () => {
    await useRecords([
      { ...record('a1', 1), loudness: measured(1) },
      { ...record('a2', 2), loudness: { status: 'tooLong' } },
      record('pad', 3),
    ])
    start()
    await vi.waitFor(async () => expect(await storedWaveform('a1')).toEqual(shapeOf(1)))
    await sleep(40)
    expect(order).toEqual(['a1'])
    expect(useProjectStore.getState().assets.a1).toMatchObject({ loudness: measured(1), waveform: shapeOf(1) })
    expect(useProjectStore.getState().assets.a2.waveform).toBeNull()
  })

  it('tudo analisado: a fila não decodifica nada de novo', async () => {
    await useRecords([
      { ...record('a1', 1), loudness: measured(1), waveform: shapeOf(1) },
      { ...record('a2', 2), loudness: measured(2), waveform: shapeOf(2) },
      record('pad', 3),
    ])
    start()
    await sleep(40)
    expect(order).toEqual([])
  })

  it('o editor aberto passa na frente da fila (e o pedido sai quando ele fecha)', async () => {
    const release = prioritizeAnalysis('a2')
    start()
    await vi.waitFor(() => expect(order).toEqual(['a2', 'a1']))
    release()
    expect(useLoudnessQueue.getState().priority).toBeNull()
  })

  it('pedido de outro editor que já fechou não desfaz o pedido do editor aberto', () => {
    const closeOld = prioritizeAnalysis('a1')
    prioritizeAnalysis('a2')
    closeOld()
    expect(useLoudnessQueue.getState().priority).toBe('a2')
  })

  it('prioridade não mede o que não é faixa do roteiro (efeito)', async () => {
    prioritizeAnalysis('pad')
    start()
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
    await sleep(20)
    expect(order).toEqual(['a1', 'a2'])
  })
})
