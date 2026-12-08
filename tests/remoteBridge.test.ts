import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as controller from '../src/app/controller'
import { installRemoteBridge, rotateRemoteCode, setRemoteEnabled, type RemoteBridgeDeps } from '../src/app/remoteBridge'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createCue, createProject } from '../src/domain/defaults'
import type { RemoteState } from '../src/remote/protocol'
import { INITIAL_REMOTE_STATUS, useRemoteStore } from '../src/store/remoteStore'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const baseState = (over: Partial<RemoteState> = {}): RemoteState => ({
  v: 1,
  ready: true,
  go: { action: 'Tocar', caption: 'A', enabled: true },
  playing: null,
  wait: null,
  lower: 'lower',
  lowerEnabled: true,
  mic: 'off',
  hostTime: 0,
  ...over,
})

const status = (over: Record<string, unknown> = {}) => ({
  type: 'stagecue:remote:status',
  enabled: true,
  url: 'http://192.168.0.2:8080/#k',
  urls: ['http://192.168.0.2:8080/#k'],
  addresses: ['192.168.0.2'],
  port: 8080,
  clients: 0,
  everConnected: false,
  error: null,
  ...over,
})

interface Harness {
  posts: Record<string, unknown>[]
  send(data: unknown): void
  notify(): void
  setState(s: RemoteState): void
  actions: { go: ReturnType<typeof vi.fn>; lowerRaise: ReturnType<typeof vi.fn>; duck: ReturnType<typeof vi.fn>; panic: ReturnType<typeof vi.fn> }
  dispose(): void
}

function setup(actionsOver: Partial<RemoteBridgeDeps['actions']> = {}): Harness {
  const posts: Record<string, unknown>[] = []
  let handler: (d: unknown) => void = () => undefined
  let notifier: () => void = () => undefined
  let current = baseState()
  const actions = { go: vi.fn(() => true), lowerRaise: vi.fn(), duck: vi.fn(), panic: vi.fn() }
  const dispose = installRemoteBridge({
    post: (m) => posts.push(m as Record<string, unknown>),
    listen: (h) => {
      handler = h
    },
    subscribe: (cb) => {
      notifier = cb
      return () => undefined
    },
    actions: { ...actions, ...actionsOver },
    state: () => current,
  })
  return { posts, send: (d) => handler(d), notify: () => notifier(), setState: (s) => (current = s), actions, dispose }
}

const states = (h: Harness) => h.posts.filter((p) => p.type === 'stagecue:remote:state')

beforeEach(() => {
  vi.useFakeTimers()
  useRemoteStore.setState({ status: INITIAL_REMOTE_STATUS })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ponte do celular', () => {
  it('manda hello ao instalar e não manda estado antes do status enabled', () => {
    const h = setup()
    expect(h.posts).toEqual([{ type: 'stagecue:remote:hello' }])
    vi.advanceTimersByTime(3000)
    expect(states(h)).toHaveLength(0)
  })

  it('go chama a ação uma vez e responde ack ok com o mesmo id', () => {
    const h = setup()
    h.send({ type: 'stagecue:remote:command', cmd: 'go', id: 'x1' })
    expect(h.actions.go).toHaveBeenCalledOnce()
    expect(h.posts).toContainEqual({ type: 'stagecue:remote:ack', id: 'x1', result: 'ok' })
  })

  it('go que retorna false responde refused', () => {
    const h = setup({ go: vi.fn(() => false) })
    h.send({ type: 'stagecue:remote:command', cmd: 'go', id: 'x2' })
    expect(h.posts).toContainEqual({ type: 'stagecue:remote:ack', id: 'x2', result: 'refused' })
  })

  it('lowerRaise, duck e panic chamam suas ações e dão ok', () => {
    const h = setup()
    h.send({ type: 'stagecue:remote:command', cmd: 'lowerRaise', id: 'a' })
    h.send({ type: 'stagecue:remote:command', cmd: 'duck', id: 'b' })
    h.send({ type: 'stagecue:remote:command', cmd: 'panic', id: 'c' })
    expect(h.actions.lowerRaise).toHaveBeenCalledOnce()
    expect(h.actions.duck).toHaveBeenCalledOnce()
    expect(h.actions.panic).toHaveBeenCalledOnce()
    expect(h.posts.filter((p) => p.result === 'ok')).toHaveLength(3)
  })

  it('dois go seguidos com ids diferentes: a guarda real deixa só um tocar', () => {
    const engine = AudioEngine.get()
    const played: string[] = []
    vi.spyOn(engine, 'playCue').mockImplementation((cue) => {
      played.push(cue.name)
      return `ch-${cue.id}`
    })
    vi.spyOn(engine, 'armCue').mockImplementation(() => undefined)
    vi.spyOn(engine, 'notice').mockImplementation(() => undefined)
    useProjectStore.setState({
      project: {
        ...createProject('Teste'),
        cues: [createCue({ id: 'a', name: 'A', assetId: 'x' }), createCue({ id: 'b', name: 'B', assetId: 'x' })],
      },
      revision: 0,
    })
    useUiStore.setState({ selectedCueId: 'a' })
    vi.advanceTimersByTime(10_000)
    const h = setup({ go: controller.go })
    h.send({ type: 'stagecue:remote:command', cmd: 'go', id: 'p1' })
    h.send({ type: 'stagecue:remote:command', cmd: 'go', id: 'p2' })
    expect(played).toEqual(['A'])
    expect(h.posts).toContainEqual({ type: 'stagecue:remote:ack', id: 'p1', result: 'ok' })
    expect(h.posts).toContainEqual({ type: 'stagecue:remote:ack', id: 'p2', result: 'refused' })
  })

  it('comando inválido é ignorado sem ack', () => {
    const h = setup()
    h.send({ type: 'stagecue:remote:command', cmd: 'explodir', id: 'z' })
    h.send({ type: 'stagecue:remote:command', cmd: 'go' })
    h.send('lixo')
    expect(h.actions.go).not.toHaveBeenCalled()
    expect(h.posts.filter((p) => p.type === 'stagecue:remote:ack')).toHaveLength(0)
  })

  it('estado: vai com o status enabled, quando muda, não quando não muda, e a cada 1000 ms', () => {
    const h = setup()
    h.send(status())
    expect(states(h)).toHaveLength(1)
    h.notify()
    expect(states(h)).toHaveLength(1) // igual: não manda
    h.setState(baseState({ mic: 'on' }))
    h.notify()
    expect(states(h)).toHaveLength(2)
    vi.advanceTimersByTime(1000)
    expect(states(h)).toHaveLength(3)
    vi.advanceTimersByTime(2000)
    expect(states(h)).toHaveLength(5)
  })

  it('status enabled:false para o batimento e enabled:true volta', () => {
    const h = setup()
    h.send(status())
    h.send(status({ enabled: false }))
    const n = states(h).length
    vi.advanceTimersByTime(3000)
    h.setState(baseState({ mic: 'on' }))
    h.notify()
    expect(states(h)).toHaveLength(n)
    h.send(status())
    expect(states(h)).toHaveLength(n + 1)
    vi.advanceTimersByTime(1000)
    expect(states(h)).toHaveLength(n + 2)
  })

  it('status vai para o store; clients 1 para 0 avisa uma vez, 0 para 0 não', () => {
    const toast = vi.spyOn(useUiStore.getState(), 'pushToast').mockImplementation(() => undefined)
    const h = setup()
    h.send(status({ clients: 0 }))
    expect(toast).not.toHaveBeenCalled()
    h.send(status({ clients: 1 }))
    expect(useRemoteStore.getState().status.clients).toBe(1)
    h.send(status({ clients: 0 }))
    expect(toast).toHaveBeenCalledOnce()
    expect(toast).toHaveBeenCalledWith('info', 'O celular desconectou. O som continua no notebook.')
    h.send(status({ clients: 0 }))
    expect(toast).toHaveBeenCalledOnce()
  })

  it('status: urls vai para o store e lixo dentro dela é ignorado', () => {
    const h = setup()
    h.send(status({ urls: ['http://a:1/?k=x', 5, 'http://b:1/?k=x'] }))
    expect(useRemoteStore.getState().status.urls).toEqual(['http://a:1/?k=x', 'http://b:1/?k=x'])
    h.send(status({ urls: undefined }))
    expect(useRemoteStore.getState().status.urls).toEqual([])
  })

  it('dispose para tudo', () => {
    const h = setup()
    h.send(status())
    h.dispose()
    const n = states(h).length
    vi.advanceTimersByTime(3000)
    expect(states(h)).toHaveLength(n)
  })
})

describe('fora do app de Windows', () => {
  it('installRemoteBridge() sem chrome.webview não faz nada', () => {
    const dispose = installRemoteBridge()
    expect(typeof dispose).toBe('function')
    dispose()
    expect(() => setRemoteEnabled(true)).not.toThrow()
    expect(() => rotateRemoteCode()).not.toThrow()
  })
})

describe('setRemoteEnabled e rotateRemoteCode', () => {
  it('postam as mensagens para o host', () => {
    const post = vi.fn()
    ;(globalThis as unknown as { chrome?: unknown }).chrome = { webview: { postMessage: post, addEventListener: vi.fn() } }
    try {
      setRemoteEnabled(true)
      rotateRemoteCode()
      expect(post).toHaveBeenNthCalledWith(1, { type: 'stagecue:remote:enable', on: true })
      expect(post).toHaveBeenNthCalledWith(2, { type: 'stagecue:remote:rotate' })
    } finally {
      delete (globalThis as unknown as { chrome?: unknown }).chrome
    }
  })
})
