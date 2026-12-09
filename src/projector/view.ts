// O que aparece no telão (página projector.html, aberta pela principal com window.open). Duas camadas
// empilhadas: a nova aparece por cima, com fusão pela opacidade, e a antiga é limpa depois. Fundo preto,
// sem cursor, fotos inteiras (object-fit: contain). Quem manda é a página principal (src/store/projectorStore.ts).

export type ScreenContent = { kind: 'black' } | { kind: 'image'; url: string } | { kind: 'stream'; stream: MediaStream }

export interface ScreenApi {
  show(content: ScreenContent, fadeMs: number): void
}

type Layer = 0 | 1

/** Qual camada recebe o conteúdo novo e qual sai. */
export function nextLayers(current: Layer): { show: Layer; hide: Layer } {
  return current === 0 ? { show: 1, hide: 0 } : { show: 0, hide: 1 }
}

/** A transição CSS da fusão (sem tempo: troca seca). */
export function fadeStyle(ms: number): string {
  return ms > 0 ? `opacity ${Math.round(ms)}ms linear` : 'none'
}

const FILL = 'position:absolute;inset:0;width:100%;height:100%;'

function clear(layer: HTMLElement): void {
  for (const video of layer.querySelectorAll('video')) {
    video.pause()
    video.srcObject = null
  }
  layer.replaceChildren()
}

function fill(layer: HTMLElement, content: ScreenContent, doc: Document): void {
  if (content.kind === 'image') {
    const img = doc.createElement('img')
    img.style.cssText = `${FILL}object-fit:contain;`
    img.alt = ''
    img.src = content.url
    layer.append(img)
  } else if (content.kind === 'stream') {
    const video = doc.createElement('video')
    video.style.cssText = `${FILL}object-fit:contain;`
    // Só a imagem: o som do vídeo sai pela página principal.
    video.muted = true
    video.autoplay = true
    video.playsInline = true
    video.srcObject = content.stream
    layer.append(video)
    video.play().catch(() => undefined)
  }
}

/** Monta as duas camadas em `root` (documento `doc`, o da janela do telão). */
export function createScreenView(root: HTMLElement, doc: Document): ScreenApi {
  root.style.cssText = `${FILL}position:fixed;background:#000;overflow:hidden;cursor:none;`
  const layers = [0, 1].map(() => {
    const layer = doc.createElement('div')
    // Camada opaca: "preto" também entra com fusão (escurece por cima do que estava).
    layer.style.cssText = `${FILL}background:#000;opacity:0;`
    root.append(layer)
    return layer
  })
  let current: Layer = 0
  let cleanup: ReturnType<typeof setTimeout> | undefined

  return {
    show(content, fadeMs) {
      if (cleanup !== undefined) clearTimeout(cleanup)
      const { show, hide } = nextLayers(current)
      current = show
      const incoming = layers[show]
      const outgoing = layers[hide]
      clear(incoming)
      fill(incoming, content, doc)
      incoming.style.transition = 'none'
      incoming.style.opacity = '0'
      incoming.style.zIndex = '2'
      outgoing.style.zIndex = '1'
      // Força o estilo inicial antes da transição (senão o navegador pula direto para o fim).
      void incoming.offsetWidth
      incoming.style.transition = fadeStyle(fadeMs)
      incoming.style.opacity = '1'
      const done = (): void => {
        cleanup = undefined
        clear(outgoing)
        outgoing.style.opacity = '0'
      }
      if (fadeMs > 0) cleanup = setTimeout(done, fadeMs + 50)
      else done()
    },
  }
}
