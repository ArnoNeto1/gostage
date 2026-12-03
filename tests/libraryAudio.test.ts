import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileSound } from '../src/library/catalog'
import { MAX_LIBRARY_FILE_BYTES, readLibraryFile, renderSynth, type LibraryFileDeps } from '../src/library/libraryAudio'
import { answerSynthRequest, type SynthReply, type SynthRequest } from '../src/library/synthRender'
import type { SynthId } from '../src/library/synths'

// Sem rede e sem Web Worker no Node: o servidor e o worker são de mentira.

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Worker de mentira: responde como o synth.worker.ts (com a mesma função) ou falha do jeito pedido. */
class FakeSynthWorker {
  onmessage: ((event: MessageEvent<SynthReply>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  readonly fault: 'none' | 'crash' | 'silent'
  constructor(fault: 'none' | 'crash' | 'silent' = 'none') {
    this.fault = fault
  }
  postMessage(request: SynthRequest): void {
    if (this.fault === 'silent') return
    if (this.fault === 'crash') {
      setTimeout(() => this.onerror?.({ message: 'o script não carregou', preventDefault: () => undefined } as ErrorEvent), 0)
      return
    }
    answerSynthRequest(request).then((data) => this.onmessage?.({ data } as MessageEvent<SynthReply>))
  }
  terminate(): void {
    this.terminated = true
  }
}

/** Fábrica que anota os workers criados. */
function workers(fault?: 'none' | 'crash' | 'silent'): { created: FakeSynthWorker[]; create: () => Worker } {
  const created: FakeSynthWorker[] = []
  return {
    created,
    create: () => {
      const worker = new FakeSynthWorker(fault)
      created.push(worker)
      return worker as unknown as Worker
    },
  }
}

const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer())

describe('sons sintetizados: gerados num Web Worker, sem travar a página', () => {
  it('o worker devolve o mesmo WAV que a página geraria e é encerrado no fim', async () => {
    const pool = workers()
    const audio = await renderSynth('ding', pool.create)
    const page = await renderSynth('ding', null)
    expect(audio.duration).toBe(1.5)
    expect(await bytesOf(audio.blob)).toEqual(await bytesOf(page.blob))
    expect(pool.created).toHaveLength(1)
    expect(pool.created[0].terminated).toBe(true)
  })

  it('worker bloqueado ou com falha: a página gera o som (e avisa no console)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const blocked = await renderSynth('ding', () => {
      throw new Error('bloqueado')
    })
    const crashing = workers('crash')
    const crashed = await renderSynth('ding', crashing.create)
    for (const audio of [blocked, crashed]) {
      expect(audio.duration).toBe(1.5)
      expect(audio.blob.size).toBe(44 + 1.5 * 48_000 * 4)
    }
    expect(crashing.created[0].terminated).toBe(true)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('worker mudo: passado o limite de tempo, é encerrado e a página gera o som', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const silent = workers('silent')
    const pending = renderSynth('ding', silent.create)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(silent.created[0].terminated).toBe(false)
    await vi.runAllTimersAsync() // o limite de tempo e a vez que a página cede antes de gerar
    expect(silent.created[0].terminated).toBe(true)
    expect((await pending).duration).toBe(1.5)
  })

  it('erro da própria receita volta como erro, sem gerar de novo na página', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const pool = workers()
    await expect(renderSynth('nao-existe' as SynthId, pool.create)).rejects.toThrow('som sintetizado desconhecido: nao-existe')
    expect(pool.created[0].terminated).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('sons de arquivo: o que houve, em frase para o operador', () => {
  const applause: FileSound = {
    id: 'aplausos-teste',
    name: 'Aplausos',
    category: 'publico',
    origin: 'gravacao',
    file: 'aplausos-teste.ogg',
    duration: 2.5,
    license: 'CC0 1.0',
    credit: 'Teste',
  }

  /** Servidor de mentira: responde `respond()` a todo pedido; a duração medida é `seconds`. */
  const serving = (respond: () => Promise<Response>, seconds = 2.5): LibraryFileDeps => ({
    fetch: respond,
    probeDuration: async () => seconds,
  })

  const OFFLINE = '“Aplausos” ainda não está nos arquivos deste GoStage para uso sem internet: abra o GoStage com internet uma vez.'

  it('sem conexão (o fetch rejeita): o som ainda não foi guardado para uso sem internet', async () => {
    await expect(readLibraryFile(applause, serving(() => Promise.reject(new TypeError('Failed to fetch'))))).rejects.toThrow(OFFLINE)
  })

  it('a conexão cai no meio da leitura: a mesma frase, nada do erro cru do navegador', async () => {
    const dropped = (): Promise<Response> => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(100))
          controller.error(new TypeError('terminated'))
        },
      })
      return Promise.resolve(new Response(body))
    }
    await expect(readLibraryFile(applause, serving(dropped))).rejects.toThrow(OFFLINE)
  })

  it('404: o arquivo não está neste GoStage; outra resposta do servidor: não deu para ler, com o código', async () => {
    const status = (code: number) => serving(async () => new Response('erro', { status: code }))
    await expect(readLibraryFile(applause, status(404))).rejects.toThrow('“Aplausos” não está nos arquivos deste GoStage (aplausos-teste.ogg).')
    await expect(readLibraryFile(applause, status(503))).rejects.toThrow('“Aplausos”: não deu para ler o arquivo da biblioteca (erro 503).')
    await expect(readLibraryFile(applause, status(403))).rejects.toThrow('(erro 403)')
  })

  it('tamanho anunciado acima do limite: recusa antes de baixar (o corpo é largado sem ler)', async () => {
    let read = false
    let cancelled = false
    const huge = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(MAX_LIBRARY_FILE_BYTES + 1) }),
      body: {
        cancel: async () => {
          cancelled = true
        },
      },
      arrayBuffer: async () => {
        read = true
        return new ArrayBuffer(10)
      },
    } as unknown as Response
    await expect(readLibraryFile(applause, serving(async () => huge))).rejects.toThrow('“Aplausos”: o arquivo da biblioteca está vazio ou grande demais.')
    expect(read).toBe(false)
    expect(cancelled).toBe(true)
  })

  it('tamanho anunciado dentro do limite (ou sem anúncio): lê normalmente', async () => {
    const announced = serving(async () => new Response(new Uint8Array(1000), { headers: { 'content-length': '1000' } }))
    expect((await readLibraryFile(applause, announced)).blob.size).toBe(1000)
    const unannounced = serving(async () => new Response(new Uint8Array(1000)))
    expect((await readLibraryFile(applause, unannounced)).duration).toBe(2.5)
  })
})
