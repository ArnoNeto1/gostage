import { stateChanged, parseRemoteCommand, type RemoteCommand, type RemoteState } from '../remote/protocol'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import { useRemoteStore, type RemoteStatus } from '../store/remoteStore'
import { useStepStore } from '../store/stepStore'
import { useUiStore } from '../store/uiStore'
import * as controller from './controller'
import { currentRemoteState } from './remoteState'

// Ponte da página com o servidor do celular, que mora no app de Windows (pasta desktop/). A página
// executa os comandos pelas mesmas funções dos botões (a guarda de toque duplo do TOCAR vale igual) e
// devolve o estado. No navegador não faz nada. O prefixo "stagecue:remote:" é interno, como o de desktopBridge.

interface WebViewChannel {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
}

const channel = (): WebViewChannel | undefined =>
  (globalThis as unknown as { chrome?: { webview?: WebViewChannel } }).chrome?.webview

const HEARTBEAT_MS = 1000
const DISCONNECTED_TOAST = 'O celular desconectou. O som continua no notebook.'

export interface RemoteBridgeDeps {
  post(message: unknown): void
  listen(handler: (data: unknown) => void): void
  /** Avisa quando algo que o estado lê pode ter mudado. Devolve o cancelamento. */
  subscribe(onChange: () => void): () => void
  actions: { go(): boolean; lowerRaise(): void; duck(): void; panic(): void }
  state(): RemoteState
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (id: unknown) => void
}

function defaultDeps(webview: WebViewChannel): RemoteBridgeDeps {
  return {
    post: (m) => webview.postMessage(m),
    listen: (handler) => webview.addEventListener('message', (e) => handler(e.data)),
    subscribe: (onChange) => {
      const offs = [
        usePlaybackStore.subscribe(onChange),
        useProjectStore.subscribe(onChange),
        useUiStore.subscribe(onChange),
        useStepStore.subscribe(onChange),
      ]
      return () => offs.forEach((off) => off())
    },
    actions: {
      go: controller.go,
      lowerRaise: controller.lowerOrRaiseAll,
      duck: controller.duckToggle,
      panic: controller.panic,
    },
    state: currentRemoteState,
  }
}

const isStatus = (m: Record<string, unknown>): boolean => m.type === 'stagecue:remote:status'

function toStatus(m: Record<string, unknown>): RemoteStatus {
  return {
    enabled: m.enabled === true,
    url: typeof m.url === 'string' ? m.url : null,
    urls: Array.isArray(m.urls) ? m.urls.filter((u): u is string => typeof u === 'string') : [],
    addresses: Array.isArray(m.addresses) ? m.addresses.filter((a): a is string => typeof a === 'string') : [],
    port: typeof m.port === 'number' ? m.port : null,
    clients: typeof m.clients === 'number' ? m.clients : 0,
    everConnected: m.everConnected === true,
    error: typeof m.error === 'string' ? m.error : null,
  }
}

/** Instala a ponte; devolve a função que a desfaz. Sem `deps`, usa o canal do WebView2 (e não faz nada fora dele). */
export function installRemoteBridge(deps?: RemoteBridgeDeps): () => void {
  let d = deps
  if (!d) {
    const webview = channel()
    if (!webview) return () => undefined
    d = defaultDeps(webview)
  }
  const bridge = d
  const setTimer = bridge.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms))
  const clearTimer = bridge.clearInterval ?? ((id) => globalThis.clearInterval(id as number))

  let enabled = false
  let last: RemoteState | null = null
  let timer: unknown = null
  let lastClients = 0

  const postState = (): void => {
    last = bridge.state()
    bridge.post({ type: 'stagecue:remote:state', state: last })
  }
  const onChange = (): void => {
    // Só monta o estado com o servidor ligado (celular ou janela de pareamento abertos).
    if (!enabled) return
    const next = bridge.state()
    if (!stateChanged(last, next)) return
    last = next
    bridge.post({ type: 'stagecue:remote:state', state: next })
  }
  const stopHeartbeat = (): void => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }

  const onStatus = (m: Record<string, unknown>): void => {
    const status = toStatus(m)
    useRemoteStore.getState().setStatus(status)
    if (lastClients > 0 && status.clients === 0) useUiStore.getState().pushToast('info', DISCONNECTED_TOAST)
    lastClients = status.clients
    if (status.enabled === enabled) return
    enabled = status.enabled
    stopHeartbeat()
    if (!enabled) return
    postState()
    timer = setTimer(postState, HEARTBEAT_MS)
  }

  const onCommand = (m: Record<string, unknown>): void => {
    const parsed = parseRemoteCommand(m)
    if (!parsed) return
    const result = run(bridge.actions, parsed.cmd) ? 'ok' : 'refused'
    bridge.post({ type: 'stagecue:remote:ack', id: parsed.id, result })
  }

  bridge.listen((data) => {
    if (typeof data !== 'object' || data === null) return
    const m = data as Record<string, unknown>
    if (isStatus(m)) onStatus(m)
    else if (m.type === 'stagecue:remote:command') onCommand(m)
  })
  const unsubscribe = bridge.subscribe(onChange)
  bridge.post({ type: 'stagecue:remote:hello' })

  return () => {
    stopHeartbeat()
    unsubscribe()
    enabled = false
  }
}

function run(actions: RemoteBridgeDeps['actions'], cmd: RemoteCommand): boolean {
  switch (cmd) {
    case 'go':
      return actions.go()
    case 'lowerRaise':
      actions.lowerRaise()
      return true
    case 'duck':
      actions.duck()
      return true
    case 'panic':
      actions.panic()
      return true
  }
}

/** Liga ou desliga o servidor do celular (janela de pareamento). */
export function setRemoteEnabled(on: boolean): void {
  channel()?.postMessage({ type: 'stagecue:remote:enable', on })
}

/** Gera outro código de pareamento (o celular antigo deixa de valer). */
export function rotateRemoteCode(): void {
  channel()?.postMessage({ type: 'stagecue:remote:rotate' })
}
