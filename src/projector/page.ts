import { createScreenView, type ScreenApi } from './view'

// Página do telão (projector.html): só monta as camadas e as entrega à página principal, que a abriu
// com window.open e manda o que mostrar por `window.gostageScreen` (mesma origem).

declare global {
  interface Window {
    gostageScreen?: ScreenApi
  }
}

const root = document.getElementById('screen')
if (root) window.gostageScreen = createScreenView(root, document)
