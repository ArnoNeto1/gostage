import type { DuckMode } from '../domain/types'
import { useMidiStore } from '../store/midiStore'
import { useProjectStore } from '../store/projectStore'
import { useUiStore, type ToastLevel } from '../store/uiStore'
import * as controller from './controller'
import type { KeyAction } from './hotkeys'
import { shortcutName } from './keymap'
import { actionFor, midiLabel, type MidiBinding } from './midiMap'
import { decodeMidi } from './midiMessage'
import { createMidiTrigger } from './midiTrigger'

// Ponte da página com a leitura MIDI do app de Windows (pasta desktop/Midi/). O host manda cada mensagem
// curta, a lista de aparelhos e os avisos ("stagecue:midi:*"); a página decide: com "Aprender" aberto a
// mensagem só ensina, senão dispara a ação pelo mesmo caminho do teclado. Fora do app de Windows não faz nada.

interface WebViewChannel {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
}

const channel = (): WebViewChannel | undefined =>
  (globalThis as unknown as { chrome?: { webview?: WebViewChannel } }).chrome?.webview

export interface MidiBridgeDeps {
  post(message: unknown): void
  listen(handler: (data: unknown) => void): void
  dispatch(action: KeyAction): void
  duckMode(): DuckMode
  toast(level: ToastLevel, message: string): void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

function defaultDeps(webview: WebViewChannel): MidiBridgeDeps {
  return {
    post: (m) => webview.postMessage(m),
    listen: (handler) => webview.addEventListener('message', (e) => handler(e.data)),
    dispatch: controller.dispatchKeyAction,
    duckMode: () => useProjectStore.getState().project?.settings.duckMode ?? 'toggle',
    toast: (level, message) => useUiStore.getState().pushToast(level, message),
  }
}

const bindingKey = (b: Pick<MidiBinding, 'kind' | 'number' | 'channel'>): string => `${b.kind}:${b.number}:${b.channel}`

const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === 'string')

/** Instala a ponte; devolve a função que a desfaz. Sem `deps`, usa o canal do WebView2 (e não faz nada fora dele). */
export function installMidiBridge(deps?: MidiBridgeDeps): () => void {
  let d = deps
  if (!d) {
    const webview = channel()
    if (!webview) return () => undefined
    d = defaultDeps(webview)
  }
  const bridge = d
  const trigger = createMidiTrigger({
    dispatch: bridge.dispatch,
    duckMode: bridge.duckMode,
    setTimer: bridge.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms)),
    clearTimer: bridge.clearTimer ?? ((h) => globalThis.clearTimeout(h as number)),
  })
  // Botões que acabaram de ensinar e ainda estão apertados: o resto do aperto (CC repetido) não dispara.
  const justLearned = new Set<string>()
  let active = true

  const releaseAll = (): void => {
    trigger.releaseAll()
    justLearned.clear()
  }
  // Aprender começando ou o mapa mudando (Tirar, reatribuir) com um botão apertado: o solto cairia em outra
  // ação ou seria engolido, e o Microfone ficaria preso / o Parar tudo dispararia sem segurar. Soltar a mais é seguro.
  const unsubscribe = useMidiStore.subscribe((state, prev) => {
    if (state.learning !== prev.learning || state.map !== prev.map) releaseAll()
  })

  const onMessage = (m: Record<string, unknown>): void => {
    const event = decodeMidi(Number(m.status), Number(m.data1), Number(m.data2))
    if (!event) return
    const key = bindingKey(event)
    const store = useMidiStore.getState()
    if (store.learning !== null) {
      // Só apertar ensina: soltar, ou o CC abaixo da metade, não.
      if (!event.pressed) return
      const moved = store.assign(store.learning, { kind: event.kind, number: event.number, channel: event.channel })
      justLearned.add(key)
      if (moved !== null) bridge.toast('info', `${midiLabel(event)} saiu de ${shortcutName(moved)}`)
      return
    }
    if (justLearned.has(key)) {
      if (!event.pressed) justLearned.delete(key)
      return
    }
    const id = actionFor(store.map, event)
    if (id !== null) trigger.onEvent(id, event)
  }

  const onNotice = (m: Record<string, unknown>): void => {
    const name = typeof m.name === 'string' ? m.name : ''
    if (m.kind === 'disconnected') {
      // O aparelho sumiu com um botão apertado: o solto nunca chega.
      releaseAll()
      bridge.toast('warning', `A controladora ${name} desconectou.`)
    } else if (m.kind === 'connected') bridge.toast('info', `${name} conectada.`)
    else if (m.kind === 'busy') bridge.toast('warning', `${name} está em uso por outro programa.`)
  }

  bridge.listen((data) => {
    if (!active || typeof data !== 'object' || data === null) return
    const m = data as Record<string, unknown>
    if (m.type === 'stagecue:midi:message') onMessage(m)
    else if (m.type === 'stagecue:midi:devices') {
      if (!isNames(m.names)) return
      useMidiStore.getState().setDevices(m.names)
      // O host pode fechar e reabrir os aparelhos sem avisar: um solto nesse intervalo se perderia.
      releaseAll()
    } else if (m.type === 'stagecue:midi:notice') onNotice(m)
  })
  bridge.post({ type: 'stagecue:midi:hello' })

  return () => {
    active = false
    unsubscribe()
    releaseAll()
  }
}
