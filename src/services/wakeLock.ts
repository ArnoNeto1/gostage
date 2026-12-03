export type WakeLockStatus = 'unsupported' | 'off' | 'active' | 'released' | 'error'
type Listener = (status: WakeLockStatus) => void

/**
 * Mantém a tela acesa durante o evento (Screen Wake Lock).
 * O sistema libera o bloqueio quando a aba fica oculta; ele é readquirido ao voltar.
 */
class WakeLockService {
  private sentinel: WakeLockSentinel | null = null
  private wanted = false
  private status: WakeLockStatus = 'off'
  private readonly listeners = new Set<Listener>()
  private visibilityBound = false

  get supported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator
  }

  getStatus(): WakeLockStatus {
    return this.supported ? this.status : 'unsupported'
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener(this.getStatus())
    return () => {
      this.listeners.delete(listener)
    }
  }

  async enable(): Promise<void> {
    this.wanted = true
    if (!this.supported) {
      this.setStatus('unsupported')
      return
    }
    this.bindVisibility()
    await this.acquire()
  }

  async disable(): Promise<void> {
    this.wanted = false
    const sentinel = this.sentinel
    this.sentinel = null
    if (sentinel) {
      try {
        await sentinel.release()
      } catch {
        // já liberado
      }
    }
    this.setStatus('off')
  }

  private async acquire(): Promise<void> {
    if (!this.wanted || this.sentinel || document.visibilityState !== 'visible') return
    try {
      const sentinel = await navigator.wakeLock.request('screen')
      if (!this.wanted) {
        void sentinel.release()
        return
      }
      this.sentinel = sentinel
      sentinel.addEventListener('release', () => {
        if (this.sentinel !== sentinel) return
        this.sentinel = null
        // Liberado pelo sistema (aba oculta, bateria fraca...): pede de novo quando a aba voltar.
        this.setStatus(this.wanted ? 'released' : 'off')
      })
      this.setStatus('active')
    } catch {
      this.setStatus('error')
    }
  }

  private bindVisibility(): void {
    if (this.visibilityBound) return
    this.visibilityBound = true
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.acquire()
    })
  }

  private setStatus(status: WakeLockStatus): void {
    if (this.status === status) return
    this.status = status
    for (const listener of this.listeners) listener(this.getStatus())
  }
}

export const wakeLock = new WakeLockService()
