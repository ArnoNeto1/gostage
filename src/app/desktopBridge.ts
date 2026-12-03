import { AudioEngine } from '../audio/AudioEngine'
import { isSoundLive } from '../audio/liveSound'
import { flushAutosave } from '../persistence/autosave'
import { isSeparating } from '../services/stemSeparation'
import { useUiStore } from '../store/uiStore'

// Ponte com o app de Windows (pasta desktop/, WebView2). No navegador não faz nada.
// Ao fechar a janela, o app pergunta o estado: a página grava o que estiver pendente e responde
// se há som tocando (microfone aberto incluído), modo ao vivo ou separação de voz em andamento
// (aí o Windows pede confirmação antes de fechar). As mensagens da separação têm canal próprio
// (services/separationHost.ts).
// O prefixo "stagecue:" das mensagens é interno e não muda com o nome do app: o MainForm.cs espera
// exatamente estes textos.

interface WebViewChannel {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
}

const channel = (): WebViewChannel | undefined =>
  (window as unknown as { chrome?: { webview?: WebViewChannel } }).chrome?.webview

/** Rodando dentro do app de Windows? */
export const isDesktopApp = (): boolean => channel() !== undefined

export function installDesktopBridge(): void {
  const webview = channel()
  if (!webview) return
  webview.addEventListener('message', (event) => {
    if (event.data !== 'stagecue:closing') return
    void flushAutosave()
      .catch(() => undefined)
      .then(() => {
        webview.postMessage({
          type: 'stagecue:close-state',
          playing: isSoundLive(AudioEngine.get()),
          live: useUiStore.getState().mode === 'live',
          separating: isSeparating(),
        })
      })
  })
}
