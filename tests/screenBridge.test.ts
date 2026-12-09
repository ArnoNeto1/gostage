import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installScreenBridge, type ScreenBridgeDeps } from '../src/projector/screenBridge'
import { useProjectorStore } from '../src/store/projectorStore'

interface Harness {
  posts: Record<string, unknown>[]
  send(data: unknown): void
  toast: ReturnType<typeof vi.fn>
  reopen: ReturnType<typeof vi.fn>
  dispose(): void
}

const SCREENS = [
  { id: '\\\\.\\DISPLAY1', name: 'Monitor 1', width: 1920, height: 1080, hasApp: true },
  { id: '\\\\.\\DISPLAY2', name: 'Monitor 2', width: 1280, height: 720, hasApp: false },
]

function setup(): Harness {
  const posts: Record<string, unknown>[] = []
  let handler: (d: unknown) => void = () => undefined
  const toast = vi.fn()
  const reopen = vi.fn()
  const deps: ScreenBridgeDeps = {
    post: (m) => posts.push(m as Record<string, unknown>),
    listen: (h) => {
      handler = h
      return () => undefined
    },
    toast,
    reopen,
    ready: Promise.resolve(),
  }
  const dispose = installScreenBridge(deps)
  return { posts, send: (d) => handler(d), toast, reopen, dispose }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('ponte do telão', () => {
  beforeEach(() => useProjectorStore.getState().reset())
  afterEach(() => useProjectorStore.getState().reset())

  it('says hello', () => {
    const h = setup()
    expect(h.posts).toEqual([{ type: 'stagecue:projector:hello' }])
    h.dispose()
  })

  it('screens message fills store', async () => {
    const h = setup()
    h.send({ type: 'stagecue:projector:screens', screens: [...SCREENS, { id: 3 }], onlyOne: false })
    await flush()
    const s = useProjectorStore.getState()
    expect(s.screens).toEqual(SCREENS)
    expect(s.onlyOne).toBe(false)
    h.send({ type: 'stagecue:projector:screens', screens: [SCREENS[0]], onlyOne: true })
    expect(useProjectorStore.getState().onlyOne).toBe(true)
    h.dispose()
  })

  it('reopens on load when it was open and the monitor is there', async () => {
    useProjectorStore.getState().loadPrefs({ targetId: SCREENS[1].id, open: true })
    const h = setup()
    h.send({ type: 'stagecue:projector:screens', screens: SCREENS, onlyOne: false })
    await flush()
    expect(h.reopen).toHaveBeenCalledTimes(1)
    // Só na primeira lista.
    h.send({ type: 'stagecue:projector:screens', screens: SCREENS, onlyOne: false })
    await flush()
    expect(h.reopen).toHaveBeenCalledTimes(1)
    h.dispose()
  })

  it('does not reopen on load when the monitor is missing', async () => {
    useProjectorStore.getState().loadPrefs({ targetId: SCREENS[1].id, open: true })
    const h = setup()
    h.send({ type: 'stagecue:projector:screens', screens: [SCREENS[0]], onlyOne: true })
    await flush()
    expect(h.reopen).not.toHaveBeenCalled()
    h.dispose()
  })

  it('lost toasts and marks closed', () => {
    useProjectorStore.getState().loadPrefs({ targetId: SCREENS[1].id, open: true })
    useProjectorStore.setState({ open: true })
    const h = setup()
    h.send({ type: 'stagecue:projector:lost', name: 'Monitor 2' })
    expect(useProjectorStore.getState().open).toBe(false)
    // O operador queria o telão: continua querendo (para reabrir na volta).
    expect(useProjectorStore.getState().prefOpen).toBe(true)
    expect(h.toast).toHaveBeenCalledWith('warning', 'O telão (Monitor 2) desconectou')
    h.dispose()
  })

  it('back reopens only when pref open', () => {
    const h = setup()
    h.send({ type: 'stagecue:projector:back', name: 'Monitor 2' })
    expect(h.reopen).not.toHaveBeenCalled()
    expect(h.toast).not.toHaveBeenCalled()

    useProjectorStore.getState().loadPrefs({ targetId: SCREENS[1].id, open: true })
    h.send({ type: 'stagecue:projector:back', name: 'Monitor 2' })
    expect(h.reopen).toHaveBeenCalledTimes(1)
    expect(h.toast).toHaveBeenCalledWith('info', 'Telão de volta em Monitor 2')
    h.dispose()
  })

  it('ignores other messages', () => {
    const h = setup()
    h.send(null)
    h.send('x')
    h.send({ type: 'stagecue:remote:status' })
    expect(h.toast).not.toHaveBeenCalled()
    h.dispose()
  })
})
