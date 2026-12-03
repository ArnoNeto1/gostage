import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createPad, createProject } from '../src/domain/defaults'
import type { AssetAnalysis, AssetLoudness, AssetRecord, AssetWaveform } from '../src/domain/types'
import { getAsset, putAsset, toAssetMeta } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb, getKv, setKv } from '../src/persistence/db'
import {
  prioritizeAnalysis,
  sanitizePendingAnalysis,
  startLoudnessQueue,
  useLoudnessQueue,
  type LoudnessQueueOptions,
} from '../src/services/loudnessQueue'
import { usePlaybackStore } from '../src/store/playbackStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'
import { cfg } from './fakeInputAudio'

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

/** Microfone da mesa ligado: aberto (sem o Cortar) também é som ao vivo. */
function setMic(open: boolean): void {
  const channel = { ...cfg('m', 'mic'), connection: 'ok' as const, cut: !open, error: null, deviceChannels: null }
  const inputs = { channels: [channel], devices: [], labelsAvailable: true }
  vi.spyOn(engine.inputs, 'snapshot', 'get').mockReturnValue(inputs)
  usePlaybackStore.setState({ engine: { ...usePlaybackStore.getState().engine, inputs } })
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
  useUiStore.setState({ mode: 'edit', toasts: [] })
  usePlaybackStore.setState({ played: {} })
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

  it('microfone da mesa aberto conta como som: não mede; cortado, mede', async () => {
    setMic(true)
    start()
    await sleep(40)
    expect(order).toEqual([])
    setMic(false)
    await vi.waitFor(() => expect(order).toEqual(['a1', 'a2']))
  })

  it('o microfone abre no meio da medição: larga na hora e mede de novo quando ele é cortado', async () => {
    const signals: AbortSignal[] = []
    start(async (blob, _duration, signal) => {
      signals.push(signal)
      if (signals.length === 1) {
        await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      }
      return fakeAnalyze(blob)
    })
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    setMic(true)
    expect(signals[0].aborted).toBe(true)
    setMic(false)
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

/**
 * Análise de mentira que anota a trava vista no banco e "derruba o app" nos áudios de `crashOn`: a
 * análise deles nunca termina (a página caiu: nada mais roda naquela sessão, nem a limpeza da trava).
 */
const crashingAnalyze =
  (crashOn: readonly string[], marks: unknown[]): LoudnessQueueOptions['analyze'] =>
  async (blob) => {
    marks.push(await getKv('analysisPending'))
    const id = await idOf(blob)
    if (!crashOn.includes(id)) return fakeAnalyze(blob)
    order.push(id)
    return new Promise<AssetAnalysis>(() => undefined)
  }

/** Uma abertura do app que cai no meio da análise: desliga a fila com a análise ainda pendurada. */
async function crashedSession(crashOn: readonly string[], marks: unknown[]): Promise<void> {
  const before = marks.length
  start(crashingAnalyze(crashOn, marks))
  await vi.waitFor(() => expect(marks).toHaveLength(before + 1))
  stop()
}

describe('fila: trava contra queda', () => {
  it('marca a análise no banco antes de decodificar e limpa ao terminar, com sucesso ou com erro de leitura', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const marks: unknown[] = []
    start(async (blob) => {
      marks.push(await getKv('analysisPending'))
      if ((await idOf(blob)) === 'a1') throw new Error('EncodingError')
      return fakeAnalyze(blob)
    })
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(marks).toEqual([
      { assetId: 'a1', attempts: 1 },
      { assetId: 'a2', attempts: 1 },
    ])
    expect(await getKv('analysisPending')).toBeUndefined()
  })

  it('análise largada (algo começou a tocar) também limpa a trava e não conta como queda', async () => {
    const marks: unknown[] = []
    start(async (blob, _duration, signal) => {
      marks.push(await getKv('analysisPending'))
      if (marks.length === 1) await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      return fakeAnalyze(blob)
    })
    await vi.waitFor(() => expect(marks).toHaveLength(1))
    setActive(1)
    await vi.waitFor(async () => expect(await getKv('analysisPending')).toBeUndefined())
    setActive(0)
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(marks.slice(0, 2)).toEqual([
      { assetId: 'a1', attempts: 1 },
      { assetId: 'a1', attempts: 1 },
    ])
  })

  it('o app caiu uma vez no meio da análise: ao reabrir, o áudio é analisado de novo (queda isolada não condena)', async () => {
    const marks: unknown[] = []
    await crashedSession(['a1'], marks)
    expect(await getKv('analysisPending')).toEqual({ assetId: 'a1', attempts: 1 })

    start(crashingAnalyze([], marks)) // reaberto: desta vez o arquivo passa
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(marks.slice(1)).toEqual([
      { assetId: 'a1', attempts: 2 },
      { assetId: 'a2', attempts: 1 },
    ])
    expect(await storedLoudness('a1')).toEqual(measured(1))
    expect(await getKv('analysisPending')).toBeUndefined()
  })

  it('o app caiu duas vezes seguidas no mesmo áudio: na abertura seguinte ele fica sem medição (gravado) e a fila segue', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const marks: unknown[] = []
    await crashedSession(['a1'], marks)
    await crashedSession(['a1'], marks)
    expect(await getKv('analysisPending')).toEqual({ assetId: 'a1', attempts: 2 })

    start(crashingAnalyze(['a1'], marks)) // 3ª abertura: a1 nem é decodificado
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(order).toEqual(['a1', 'a1', 'a2'])
    expect(await storedLoudness('a1')).toEqual({ status: 'tooLong' })
    expect(useProjectStore.getState().assets.a1.loudness).toEqual({ status: 'tooLong' })
    expect(await getKv('analysisPending')).toBeUndefined()
  })

  it('queda no meio de outro áudio não soma: a contagem é do mesmo áudio, seguida', async () => {
    const marks: unknown[] = []
    await setKv('analysisPending', { assetId: 'pad', attempts: 1 }) // caiu analisando outro áudio
    start(crashingAnalyze([], marks))
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(marks).toEqual([
      { assetId: 'a1', attempts: 1 },
      { assetId: 'a2', attempts: 1 },
    ])
  })

  it('trava estranha no banco é ignorada (o áudio é analisado normalmente)', async () => {
    expect(sanitizePendingAnalysis({ assetId: 'a1', attempts: 2, extra: true })).toEqual({ assetId: 'a1', attempts: 2 })
    const wrong: unknown[] = [
      undefined,
      null,
      'a1',
      [],
      {},
      { assetId: '', attempts: 1 },
      { assetId: 5, attempts: 1 },
      { assetId: 'a1' },
      { assetId: 'a1', attempts: 0 },
      { assetId: 'a1', attempts: 1.5 },
      { assetId: 'a1', attempts: '2' },
      { assetId: 'a1', attempts: Number.NaN },
      { assetId: 'x'.repeat(101), attempts: 1 },
    ]
    for (const raw of wrong) expect(sanitizePendingAnalysis(raw)).toBeNull()

    await setKv('analysisPending', { assetId: 'a1', attempts: 'muitas' })
    start()
    await vi.waitFor(async () => expect(await storedLoudness('a1')).toEqual(measured(1)))
  })
})

describe('fila: aviso quando a medição muda uma faixa que já tocou', () => {
  const toasts = () => useUiStore.getState().toasts.map((t) => [t.level, t.message])

  it('faixa que já tocou nesta sessão (sem ajuste) recebe a medição: um aviso com o ajuste novo', async () => {
    usePlaybackStore.setState({ played: { c2: Date.now() } })
    start()
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    // a2: −12 LUFS com pico em −1 dBFS → desce 4 dB até o alvo (−16 LUFS). a1 (não tocou): sem aviso.
    expect(toasts()).toEqual([['info', '“Hino” foi medida: daqui em diante toca 4,0 dB mais baixo (Nivelar o volume)']])
  })

  it('faixa mais baixa que o alvo: "mais alto"', async () => {
    usePlaybackStore.setState({ played: { c2: 1 } })
    start(async (blob) => {
      const result = await fakeAnalyze(blob)
      return (await idOf(blob)) === 'a2' ? { ...result, loudness: { status: 'measured', lufs: -22.2, peak: -9 } } : result
    })
    await vi.waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()).toEqual([['info', '“Hino” foi medida: daqui em diante toca 6,2 dB mais alto (Nivelar o volume)']])
  })

  it('sem aviso: nivelamento desligado, ajuste menor que 1 dB ou faixa que já estava medida', async () => {
    usePlaybackStore.setState({ played: { c1: 1, c2: 2 } })
    const project = useProjectStore.getState().project
    if (!project) throw new Error('sem evento')
    useProjectStore.setState({ project: { ...project, settings: { ...project.settings, levelMusic: false } } })
    start()
    await vi.waitFor(async () => expect(await storedLoudness('a2')).toEqual(measured(2)))
    expect(toasts()).toEqual([])
    stop()

    // Ligado, mas a1 fica a 0,5 dB do alvo e a2 já estava medida (só faltava a forma de onda).
    useProjectStore.setState({ project })
    await useRecords([record('a1', 1), { ...record('a2', 2), loudness: measured(2) }, record('pad', 3)])
    start(async (blob) => {
      const result = await fakeAnalyze(blob)
      return (await idOf(blob)) === 'a1' ? { ...result, loudness: { status: 'measured', lufs: -16.5, peak: -3 } } : result
    })
    await vi.waitFor(async () => expect(await storedWaveform('a2')).toEqual(shapeOf(2)))
    expect(toasts()).toEqual([])
  })
})
