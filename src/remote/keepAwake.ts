// Mantém a tela do celular acesa. Pela rede local (http) o navegador não libera o wakeLock, então, sem ele, toca um
// vídeo mudo de 1,5 s em repetição (o truque do NoSleep). Os dois só começam num toque na tela (exigência do navegador).

/** WebM mínimo (VP8, 16x16, sem áudio), embutido: a página não busca nada de fora. */
const VIDEO =
  'data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAALBEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgcFNu4xTq4QcU7trU6yCAq/srgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYREonTuTYCGQ2hyb21lV0GGQ2hyb21lFlSua6mup9eBAXPFh3WoUF7bRc2DgQFV7oEBhoVWX1ZQOOCKsIEQuoEQU8CBAR9DtnUBAAAAAAAB4ueBAKDOoaOBAAAAEAIAnQEqEAAQAAAHCIWFiJmEiAEkEABgawD+/6olgHWhpqak7oEBpZ8QAgCdASoQABAAAYcIhYWImYSICAIADA1gAP7+TeAAoLmhmYEAZACxAQAAEA0QAMABgf+gYAAA/v+rUIB1oZimlu6BAaWRsQEABhBcABgAGFgv9AAIAAD7gQCgtqGWgQErANEBAAAQCSAAwADCwX+gAEAAAHWhmKaW7oEBpZGxAQAGEFQAGAAYWC/0AAgAAPuBZKC3oZaBAfMA0QEAABAJIADAAMLBf6AAQAAAdaGYppbugQGlkbEBAAYQTAAYABhYL/QACAAA+4IBK6C3oZaBArsA0QEAABAJIADAAMLBf6AAQAAAdaGYppbugQGlkbEBAAYQNAAYABhYL/QACAAA+4IB86C3oZaBA4MA0QEAABAJIADAAMLBf6AAQAAAdaGYppbugQGlkbEBAAYQLAAYABhYL/QACAAA+4ICu6C3oZaBBEsA0QEAABAJIADAAMLBf6AAQAAAdaGYppbugQGlkbEBAAYQJAAYABhYL/QACAAA+4IDg6C2oZWBBRMAsQEAABAJIKMAAwsF/oABAAB1oZimlu6BAaWRsQEABhAsFGAAYWC/0AAgAAD7ggRLHFO7a427i7OBALeG94EB8YHB'

interface WakeLockSentinelLike {
  addEventListener(type: 'release', listener: () => void): void
}
interface WakeLockApi {
  request(type: 'screen'): Promise<WakeLockSentinelLike>
}

/**
 * Chame uma vez ao abrir a página. Liga no primeiro toque e, se a tela apagar e voltar (aba escondida), religa ao
 * voltar. Nunca lança: sem permissão, a página só não impede a tela de apagar.
 */
export function keepAwake(): void {
  let video: HTMLVideoElement | null = null
  let started = false
  let locking = false
  let locked = false

  /** Pede o wakeLock uma vez; só pede de novo depois que o navegador o solta. */
  const lock = (): void => {
    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock
    if (!wakeLock || locked || locking) return
    locking = true
    wakeLock
      .request('screen')
      .then((sentinel) => {
        locked = true
        sentinel.addEventListener('release', () => {
          locked = false
        })
      })
      .catch(() => {})
      .finally(() => {
        locking = false
      })
  }

  const start = (): void => {
    started = true
    lock()
    if (!video) {
      video = document.createElement('video')
      video.setAttribute('playsinline', '')
      video.setAttribute('muted', '')
      video.muted = true
      video.loop = true
      video.src = VIDEO
      video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0.01;pointer-events:none'
      document.body.appendChild(video)
    }
    if (video.paused) video.play().catch(() => {})
  }

  document.addEventListener('pointerdown', start, { passive: true })
  // O wakeLock cai com a aba escondida e o vídeo pausa: ao voltar, pede de novo sem esperar um toque.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && started) start()
  })
}
