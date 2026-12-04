import { afterEach, describe, expect, it, vi } from 'vitest'
import { BeatHostError, createBeatModelRunner } from '../src/services/beatModelHost'
import { beatInputView, beatOutputViews } from '../src/services/beatProtocol'
import { HostSilentError } from '../src/services/separationHost'
import { FakeHost } from './fakeSeparationHost'

const FRAMES = 1500
const BINS = 128
const never = new AbortController().signal

type Sent = { type: string; id: string; chunks?: number }

const sentTypes = (host: FakeHost): string[] => host.sent.map((message) => (message as Sent).type)

/** Entrada conhecida: 1ª faixa = número do quadro; última faixa = número do quadro + 0,5. */
function fillKnown(input: Float32Array): void {
  input.fill(0.25)
  for (let frame = 0; frame < input.length / BINS; frame++) {
    input[frame * BINS] = frame
    input[frame * BINS + BINS - 1] = frame + 0.5
  }
}

interface AppOptions {
  /** Depois do primeiro trecho, para e só responde ao cancelar. */
  hold?: boolean
  /** Recusa o pedido com este erro (no lugar do buffer). */
  refuse?: { message: string; fatal?: boolean; busy?: boolean }
  /** Falha com esta frase depois do primeiro trecho. */
  failMidway?: string
}

/**
 * App de mentira para as batidas: entrega o buffer e, com a entrada pronta, "roda o modelo" trecho a
 * trecho (batida = 1ª faixa do quadro; tempo forte = −última faixa), com o progresso e o fim. Devolve
 * o id do pedido e o buffer entregue.
 */
function fakeBeatApp(host: FakeHost, options: AppOptions = {}): { id: string; buffer: ArrayBuffer | null } {
  const given: { id: string; buffer: ArrayBuffer | null } = { id: '', buffer: null }
  let chunks = 0
  const post = host.post.bind(host)
  host.post = (message: object) => {
    post(message)
    const m = message as Sent
    const later = (fn: () => void): void => void setTimeout(fn, 0)
    if (m.type === 'stagecue:beats:start') {
      given.id = m.id
      chunks = m.chunks ?? 0
      const refuse = options.refuse
      if (refuse) later(() => host.emit({ type: 'stagecue:beats:error', id: m.id, ...refuse }))
      else later(() => (given.buffer = host.giveBeats(m.id, chunks)))
    }
    if (m.type === 'stagecue:beats:cancel') later(() => host.emit({ type: 'stagecue:beats:canceled', id: m.id }))
    if (m.type !== 'stagecue:beats:input-ready' || !given.buffer) return
    const shared = given.buffer
    later(() => {
      host.emit({ type: 'stagecue:beats:progress', id: m.id, done: 0, total: chunks })
      const input = beatInputView(shared, chunks)
      const { beat, downbeat } = beatOutputViews(shared, chunks)
      for (let c = 0; c < chunks; c++) {
        for (let t = 0; t < FRAMES; t++) {
          const frame = c * FRAMES + t
          beat[frame] = input[frame * BINS]
          downbeat[frame] = -input[frame * BINS + BINS - 1]
        }
        host.emit({ type: 'stagecue:beats:progress', id: m.id, done: c + 1, total: chunks })
        if (c === 0 && options.hold) return
        if (c === 0 && options.failMidway) {
          host.emit({ type: 'stagecue:beats:error', id: m.id, message: options.failMidway })
          return
        }
      }
      host.emit({ type: 'stagecue:beats:done', id: m.id, chunks })
    })
  }
  return given
}

describe('modelo de batidas no app: caminho feliz', () => {
  it('pede, grava a entrada direto no buffer, espera o fim e devolve cópias; o buffer é solto e o canal fechado', async () => {
    const host = new FakeHost()
    const app = fakeBeatApp(host)
    const fill = vi.fn(fillKnown)
    const result = await createBeatModelRunner(host)(2, fill, never)

    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:input-ready'])
    expect(host.sent[0]).toEqual({ type: 'stagecue:beats:start', id: app.id, chunks: 2, frames: 1500, bins: 128 })
    expect(host.sent[1]).toEqual({ type: 'stagecue:beats:input-ready', id: app.id })
    // `fill` recebeu a parte das entradas do buffer compartilhado, sem cópia.
    expect(fill).toHaveBeenCalledTimes(1)
    const view = fill.mock.calls[0][0]
    expect(view.buffer).toBe(app.buffer)
    expect([view.byteOffset, view.length]).toEqual([0, 2 * FRAMES * BINS])
    // Saídas: trechos × 1500 quadros cada, com o que o app gravou.
    expect([result.beat.length, result.downbeat.length]).toEqual([2 * FRAMES, 2 * FRAMES])
    for (const frame of [0, 1, 1499, 1500, 2999]) {
      expect(result.beat[frame]).toBe(frame)
      expect(result.downbeat[frame]).toBe(-(frame + 0.5))
    }
    // Cópias: mexer no buffer compartilhado depois não muda nada.
    expect(result.beat.buffer).not.toBe(app.buffer)
    expect(result.downbeat.buffer).not.toBe(app.buffer)
    new Float32Array(app.buffer!).fill(7)
    expect([result.beat[2999], result.downbeat[2999]]).toEqual([2999, -2999.5])
    expect(host.released).toEqual([app.buffer])
    expect(host.listening).toBe(false)
  })

  it('mensagens e buffers da separação (mesmo id) não entram na análise; o buffer dela que ninguém pegou é solto', async () => {
    const host = new FakeHost()
    const app = fakeBeatApp(host)
    const strangers: ArrayBuffer[] = []
    const post = host.post.bind(host)
    host.post = (message: object) => {
      const m = message as Sent
      if (m.type === 'stagecue:beats:start') {
        strangers.push(host.give(m.id, 4))
        host.emit({ type: 'stagecue:separate:error', id: m.id, message: 'Falhou.' })
        host.emit({ type: 'stagecue:separate:done', id: m.id, frames: 4 })
      }
      post(message)
    }
    const result = await createBeatModelRunner(host)(1, fillKnown, never)
    expect(result.beat[5]).toBe(5)
    expect(host.released).toEqual([...strangers, app.buffer])
    expect(host.listening).toBe(false)
  })
})

describe('modelo de batidas no app: erros', () => {
  it('erro do app vira BeatHostError com o `fatal` e o `busy` certos; nada fica preso', async () => {
    const cases = [
      { refuse: { message: 'O modelo de batidas está danificado. Reinstale o GoStage.', fatal: true }, fatal: true, busy: false },
      { refuse: { message: 'Pedido de análise das batidas inválido.' }, fatal: false, busy: false },
      // Recusa passageira (outra análise ainda parando ou a separação ocupada): a fila tenta de novo depois.
      { refuse: { message: 'Outra análise ou separação em andamento.', busy: true }, fatal: false, busy: true },
    ]
    for (const { refuse, fatal, busy } of cases) {
      const host = new FakeHost()
      fakeBeatApp(host, { refuse })
      const fill = vi.fn()
      const error = await createBeatModelRunner(host)(1, fill, never).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(BeatHostError)
      expect(error).toMatchObject({ name: 'BeatHostError', message: refuse.message, fatal, busy })
      expect(fill).not.toHaveBeenCalled()
      expect(sentTypes(host)).toEqual(['stagecue:beats:start']) // o app já encerrou o pedido: nada a cancelar
      expect(host.released).toEqual([])
      expect(host.listening).toBe(false)
    }
  })

  it('erro no meio da análise: BeatHostError não fatal e o buffer é solto', async () => {
    const host = new FakeHost()
    const app = fakeBeatApp(host, { failMidway: 'O motor de IA falhou: sem memória.' })
    const error = await createBeatModelRunner(host)(2, fillKnown, never).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(BeatHostError)
    expect(error).toMatchObject({ message: 'O motor de IA falhou: sem memória.', fatal: false, busy: false })
    expect(host.released).toEqual([app.buffer])
    expect(host.listening).toBe(false)
  })

  it('o app interrompe a análise: BeatHostError não fatal', async () => {
    const host = new FakeHost()
    const post = host.post.bind(host)
    host.post = (message: object) => {
      post(message)
      const m = message as Sent
      if (m.type === 'stagecue:beats:start') setTimeout(() => host.giveBeats(m.id, 1), 0)
      if (m.type === 'stagecue:beats:input-ready') setTimeout(() => host.emit({ type: 'stagecue:beats:canceled', id: m.id }), 0)
    }
    const error = await createBeatModelRunner(host)(1, fillKnown, never).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(BeatHostError)
    expect(error).toMatchObject({ fatal: false, busy: false })
    expect(host.released).toHaveLength(1)
    expect(host.listening).toBe(false)
  })

  it('buffer de tamanho errado: rejeita, avisa o app e solta o buffer', async () => {
    const host = new FakeHost()
    let wrong: ArrayBuffer | null = null
    const post = host.post.bind(host)
    host.post = (message: object) => {
      post(message)
      const m = message as Sent
      if (m.type === 'stagecue:beats:start') setTimeout(() => (wrong = host.giveBeats(m.id, 1)), 0) // pediu 2
    }
    const fill = vi.fn()
    const error = await createBeatModelRunner(host)(2, fill, never).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(BeatHostError)
    expect(fill).not.toHaveBeenCalled()
    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:cancel'])
    expect(host.released).toEqual([wrong])
    expect(host.listening).toBe(false)
  })

  it('`fill` que falha: rejeita com o erro dele, avisa o app e solta o buffer', async () => {
    const host = new FakeHost()
    const app = fakeBeatApp(host)
    const broken = new Error('espectrograma quebrado')
    const error = await createBeatModelRunner(host)(1, () => {
      throw broken
    }, never).catch((err: unknown) => err)
    expect(error).toBe(broken)
    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:cancel'])
    expect(host.released).toEqual([app.buffer])
  })

  it('trechos fora de 1..64: recusa sem falar com o app', async () => {
    const host = new FakeHost()
    for (const chunks of [0, 65, 1.5, Number.NaN]) {
      await expect(createBeatModelRunner(host)(chunks, fillKnown, never)).rejects.toBeInstanceOf(RangeError)
    }
    expect(host.sent).toEqual([])
    expect(host.listening).toBe(false)
  })
})

describe('modelo de batidas no app: abortar', () => {
  it('abortar no meio manda cancel, solta o buffer e rejeita com o motivo', async () => {
    const host = new FakeHost()
    const app = fakeBeatApp(host, { hold: true })
    const controller = new AbortController()
    const run = createBeatModelRunner(host)(2, fillKnown, controller.signal)
    await vi.waitFor(() => expect(sentTypes(host)).toContain('stagecue:beats:input-ready'))
    await new Promise((resolve) => setTimeout(resolve, 5)) // o primeiro trecho fica pronto
    controller.abort(new Error('começou a tocar um som'))
    await expect(run).rejects.toThrow('começou a tocar um som')
    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:input-ready', 'stagecue:beats:cancel'])
    expect(host.released).toEqual([app.buffer])
    expect(host.listening).toBe(false)
  })

  it('já abortado: rejeita sem falar com o app', async () => {
    const host = new FakeHost()
    const controller = new AbortController()
    controller.abort(new Error('ao vivo'))
    await expect(createBeatModelRunner(host)(1, fillKnown, controller.signal)).rejects.toThrow('ao vivo')
    expect(host.sent).toEqual([])
  })

  it('abortado antes do buffer: avisa o app, e o buffer que chega depois (ninguém pega) é solto', async () => {
    const host = new FakeHost()
    let id = ''
    const post = host.post.bind(host)
    host.post = (message: object) => {
      post(message)
      id = (message as Sent).id
    }
    const controller = new AbortController()
    const run = createBeatModelRunner(host)(1, fillKnown, controller.signal)
    controller.abort(new Error('ao vivo'))
    await expect(run).rejects.toThrow('ao vivo')
    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:cancel'])
    const late = host.giveBeats(id, 1) // o app já tinha mandado antes de ver o cancelamento
    expect(host.released).toEqual([late])
    expect(host.listening).toBe(false)
  })
})

describe('modelo de batidas no app: sem notícia', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Acompanha a promessa sem esperar por ela (relógio falso). */
  function watch(promise: Promise<unknown>): { settled: boolean; error: unknown } {
    const state = { settled: false, error: undefined as unknown }
    promise.then(
      () => (state.settled = true),
      (error: unknown) => {
        state.settled = true
        state.error = error
      },
    )
    return state
  }

  it('10 s sem o buffer: HostSilentError e o app é avisado', async () => {
    vi.useFakeTimers()
    const host = new FakeHost()
    const state = watch(createBeatModelRunner(host)(1, fillKnown, never))
    await vi.advanceTimersByTimeAsync(9_999)
    expect(state.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.error).toBeInstanceOf(HostSilentError)
    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:cancel'])
    expect(host.listening).toBe(false)
  })

  it('30 s sem notícia entre um evento e outro: HostSilentError, cancel e o buffer solto', async () => {
    vi.useFakeTimers()
    const host = new FakeHost()
    let buffer: ArrayBuffer | null = null
    let id = ''
    const post = host.post.bind(host)
    host.post = (message: object) => {
      post(message)
      const m = message as Sent
      id = m.id
      if (m.type === 'stagecue:beats:start') buffer = host.giveBeats(m.id, 1)
    }
    const state = watch(createBeatModelRunner(host)(1, fillKnown, never))
    await vi.advanceTimersByTimeAsync(0)
    expect(sentTypes(host)).toEqual(['stagecue:beats:start', 'stagecue:beats:input-ready'])
    await vi.advanceTimersByTimeAsync(20_000)
    host.emit({ type: 'stagecue:beats:progress', id, done: 0, total: 1 }) // notícia: o prazo recomeça
    await vi.advanceTimersByTimeAsync(29_999)
    expect(state.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.error).toBeInstanceOf(HostSilentError)
    expect(sentTypes(host).at(-1)).toBe('stagecue:beats:cancel')
    expect(host.released).toEqual([buffer])
    expect(host.listening).toBe(false)
  })
})

describe('app de Windows (WebView2): buffers de batidas', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  /** WebView2 de mentira com buffers compartilhados; o canal do app é criado de novo (módulo novo). */
  async function desktopWithFakeWebView() {
    const listeners = new Map<string, Set<(event: unknown) => void>>()
    const released: ArrayBuffer[] = []
    const posted: object[] = []
    vi.stubGlobal('window', {
      chrome: {
        webview: {
          postMessage: (message: object) => posted.push(message),
          addEventListener: (type: string, listener: (event: unknown) => void) => {
            if (!listeners.has(type)) listeners.set(type, new Set())
            listeners.get(type)!.add(listener)
          },
          removeEventListener: (type: string, listener: (event: unknown) => void) => listeners.get(type)?.delete(listener),
          releaseBuffer: (buffer: ArrayBuffer) => released.push(buffer),
        },
      },
    })
    vi.resetModules()
    const { desktopSeparationHost } = await import('../src/services/separationHost')
    const host = desktopSeparationHost()
    const dispatch = (type: string, event: unknown): void => {
      for (const listener of listeners.get(type) ?? []) listener(event)
    }
    const deliver = (additionalData: unknown, bytes = 8): ArrayBuffer => {
      const buffer = new ArrayBuffer(bytes)
      dispatch('sharedbufferreceived', { additionalData, getBuffer: () => buffer })
      return buffer
    }
    return { host, released, posted, deliver, dispatch }
  }

  it('buffer de batidas que ninguém pegou é solto na hora (como o da separação); o de outra coisa, não', async () => {
    const app = await desktopWithFakeWebView()
    expect(app.host).not.toBeNull()
    const beats = app.deliver({ type: 'stagecue:beats:buffer', id: 'job1', chunks: 2 })
    const separation = app.deliver({ type: 'stagecue:separate:buffer', id: 'job2', frames: 10 })
    app.deliver({ type: 'outra-coisa', id: 'job3', chunks: 2 })
    expect(app.released).toEqual([beats, separation])
  })

  it('o buffer de um pedido em andamento fica com ele e é solto uma vez só, quando a análise termina', async () => {
    const app = await desktopWithFakeWebView()
    const controller = new AbortController()
    const run = createBeatModelRunner(app.host!)(1, fillKnown, controller.signal)
    const id = (app.posted[0] as Sent).id
    const buffer = app.deliver({ type: 'stagecue:beats:buffer', id, chunks: 1 }, 1500 * 130 * 4)
    expect(app.released).toEqual([]) // é do pedido: o app não solta
    await vi.waitFor(() => expect(app.posted.map((m) => (m as Sent).type)).toContain('stagecue:beats:input-ready'))
    controller.abort(new Error('ao vivo'))
    await expect(run).rejects.toThrow('ao vivo')
    expect(app.released).toEqual([buffer])
    expect(app.posted.map((m) => (m as Sent).type).at(-1)).toBe('stagecue:beats:cancel')
  })
})
