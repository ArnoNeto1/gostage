import { loadProjectorPrefs } from '../services/projectorPreferences'
import { useProjectorStore, type ScreenInfo } from '../store/projectorStore'
import { useUiStore, type ToastLevel } from '../store/uiStore'

// Ponte da página com os monitores do app de Windows (desktop/Projector/ProjectorBridge.cs). O app manda a
// lista de monitores ("screens") e avisa quando o monitor do telão some ("lost": o app já fechou a janela)
// ou volta ("back"). Ao carregar, se o telão estava aberto e o monitor está ligado, reabre. Fora do app não
// faz nada. O prefixo "stagecue:projector:" é interno: o MainForm.cs espera exatamente estes textos.

interface WebViewChannel {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
}

const channel = (): WebViewChannel | undefined =>
  (globalThis as unknown as { chrome?: { webview?: WebViewChannel } }).chrome?.webview

export interface ScreenBridgeDeps {
  post(message: unknown): void
  /** Ouve as mensagens do app; devolve o cancelamento. */
  listen(handler: (data: unknown) => void): () => void
  toast(level: ToastLevel, message: string): void
  /** Abre o telão de novo (no monitor guardado). */
  reopen(): void
  /** Preferências lidas (antes disso não dá para saber se reabre). */
  ready?: Promise<unknown>
}

function defaultDeps(webview: WebViewChannel): ScreenBridgeDeps {
  return {
    post: (m) => webview.postMessage(m),
    listen: (handler) => {
      const listener = (e: MessageEvent<unknown>): void => handler(e.data)
      webview.addEventListener('message', listener)
      return () => webview.removeEventListener('message', listener)
    },
    toast: (level, message) => useUiStore.getState().pushToast(level, message),
    reopen: () => {
      void useProjectorStore.getState().openScreen()
    },
    ready: loadProjectorPrefs(),
  }
}

const asMessage = (data: unknown): Record<string, unknown> | null =>
  typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null

function isScreen(v: unknown): v is ScreenInfo {
  const s = asMessage(v)
  return (
    s !== null &&
    typeof s.id === 'string' &&
    typeof s.name === 'string' &&
    typeof s.width === 'number' &&
    typeof s.height === 'number' &&
    typeof s.hasApp === 'boolean'
  )
}

const toScreens = (v: unknown): ScreenInfo[] =>
  Array.isArray(v)
    ? v.filter(isScreen).map((s) => ({ id: s.id, name: s.name, width: s.width, height: s.height, hasApp: s.hasApp }))
    : []

const nameOf = (m: Record<string, unknown>): string => (typeof m.name === 'string' ? m.name : 'monitor')

/** Instala a ponte; devolve a função que a desfaz. Sem `deps`, usa o canal do WebView2 (e não faz nada fora dele). */
export function installScreenBridge(deps?: ScreenBridgeDeps): () => void {
  let d = deps
  if (!d) {
    const webview = channel()
    if (!webview) return () => undefined
    d = defaultDeps(webview)
  }
  const bridge = d
  const ready = bridge.ready ?? Promise.resolve()
  let firstList = true
  let active = true

  const onScreens = (m: Record<string, unknown>): void => {
    const screens = toScreens(m.screens)
    useProjectorStore.getState().setScreens(screens, m.onlyOne === true)
    if (!firstList) return
    firstList = false
    // Página recarregada (ou app aberto) com o telão aberto antes: reabre no mesmo monitor, se ele está ligado.
    void ready.then(() => {
      const s = useProjectorStore.getState()
      if (!active || !s.prefOpen || s.open) return
      if (s.targetId !== null && s.screens.some((x) => x.id === s.targetId)) bridge.reopen()
    })
  }

  const stop = bridge.listen((data) => {
    const m = asMessage(data)
    if (!m) return
    switch (m.type) {
      case 'stagecue:projector:screens':
        onScreens(m)
        break
      case 'stagecue:projector:lost':
        useProjectorStore.getState().markLost()
        bridge.toast('warning', `O telão (${nameOf(m)}) desconectou`)
        break
      case 'stagecue:projector:back':
        if (!useProjectorStore.getState().prefOpen) break
        bridge.reopen()
        bridge.toast('info', `Telão de volta em ${nameOf(m)}`)
        break
    }
  })
  bridge.post({ type: 'stagecue:projector:hello' })

  return () => {
    active = false
    stop()
  }
}
