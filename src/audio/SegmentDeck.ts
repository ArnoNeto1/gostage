import type { AssetRegistry } from './AssetRegistry'
import { LOOP_PRELOAD_LEAD, MEDIA_READY_TIMEOUT_MS, MICRO_FADE } from './constants'
import { closeMediaSegment, describeMediaError, isVideoElement, openMediaSegment, type MediaSegment } from './mediaSegment'
import { isVideoKey } from './mediaSource'
import { rampTo, rampWithAt } from './ramp'

/** Se o evento `seeked` não vier, libera o deck mesmo assim (ms). */
const SEEK_TIMEOUT_MS = 1500

export interface DeckOptions {
  ctx: AudioContext
  registry: AssetRegistry
  assetId: string
  trimIn: number
  /** Onde o segmento principal abre (s); sem isso, no Trim In. O loop continua voltando ao Trim In. */
  openAt?: number
  /** Para onde os segmentos tocam (o envelope do canal). */
  destination: AudioNode
  /** O canal deveria estar soando? (seek e giro de loop só retomam o play nesse caso). */
  isRunning(): boolean
  /** O loop continua ligado? */
  isLooping(): boolean
  /** Falha fatal no segmento principal. */
  onFatal(err: unknown): void
  /** Duração real descoberta pelo <audio> (s). */
  onDuration(seconds: number): void
}

/**
 * Os <audio> de um canal do roteiro: o segmento principal, o pré-carregado para o próximo
 * giro do loop, o da próxima volta do trecho (à parte, cuidado pelo Vamp) e os que estão saindo
 * numa passagem. Trocas e seeks sempre com micro-fade (ou na passagem agendada da volta do trecho).
 * Cada segmento segura uma referência da ObjectURL do asset (liberada ao fechar).
 */
export class SegmentDeck {
  private readonly opts: DeckOptions
  private current: MediaSegment | null = null
  private next: MediaSegment | null = null
  /** Segmentos à parte: o da próxima volta do trecho, aberto parado e mudo. Fecham junto com o deck. */
  private readonly aside = new Set<MediaSegment>()
  private readonly retiring = new Set<MediaSegment>()
  private opening: Promise<MediaSegment> | null = null
  private openingNext = false
  /** Seek ou giro de loop em andamento. */
  private busy = false
  /** Seek pedido enquanto ocupado: aplicado assim que o deck libera (o último pedido vence). */
  private queuedSeek: number | null = null
  /** Velocidade pedida para o segmento principal (vale também quando ele termina de abrir). */
  private requestedRate = 1
  private disposed = false
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(opts: DeckOptions) {
    this.opts = opts
  }

  /** Posição do segmento principal (s); `null` se ainda não abriu. */
  get position(): number | null {
    return this.current ? this.current.el.currentTime : null
  }

  /** O <video> do segmento principal (linha de vídeo do telão); `null` em música ou antes de abrir. */
  get video(): HTMLVideoElement | null {
    const el = this.current?.el
    return el && isVideoKey(this.opts.assetId) ? (el as HTMLVideoElement) : null
  }

  get ended(): boolean {
    return this.current?.el.ended ?? false
  }

  get isBusy(): boolean {
    return this.busy
  }

  /** Velocidade pedida para o segmento principal. */
  get rate(): number {
    return this.requestedRate
  }

  /** Abre o segmento principal no Trim In, ou em `openAt` (idempotente). */
  ensureMain(): Promise<MediaSegment> {
    if (this.current) return Promise.resolve(this.current)
    if (!this.opening) {
      this.opening = this.openSegment('main', 1, this.opts.openAt ?? this.opts.trimIn).then(
        (segment) => {
          this.opening = null
          if (this.disposed) {
            this.closeSegment(segment)
            throw new Error('Canal descartado durante o carregamento')
          }
          segment.el.playbackRate = this.requestedRate
          this.current = segment
          return segment
        },
        (err: unknown) => {
          this.opening = null
          throw err
        },
      )
    }
    return this.opening
  }

  async playMain(): Promise<void> {
    const segment = await this.ensureMain()
    if (!this.disposed) await segment.el.play()
  }

  pauseMain(): void {
    this.current?.el.pause()
  }

  resumeMain(): Promise<void> {
    return this.current ? this.current.el.play() : Promise.resolve()
  }

  /**
   * Velocidade do segmento principal (a da entrada alinhada); o tom fica (preservesPitch padrão). Pedida
   * com ele ainda abrindo (a próxima começa logo depois de criada), vale quando ele abrir.
   */
  setRate(rate: number): void {
    if (this.disposed || !Number.isFinite(rate) || rate <= 0) return
    this.requestedRate = rate
    if (this.current) this.current.el.playbackRate = rate
  }

  /** Seek no segmento principal: micro-fade, busca, micro-fade de volta. Se ocupado, fica na fila. */
  seek(position: number): void {
    const segment = this.current
    if (!segment || this.disposed) return
    if (this.busy) {
      this.queuedSeek = position
      return
    }
    this.busy = true
    this.silenceThen(segment, () => this.seekSegment(segment, position))
  }

  /** Watchdog do loop: pré-carrega o próximo segmento e gira na hora certa. */
  loopTick(remaining: number, xfade: number): void {
    const segment = this.current
    if (!segment || this.busy || this.disposed) return
    if (segment.el.ended) {
      this.loopBySeek()
      return
    }
    if (!this.next && !this.openingNext && remaining <= LOOP_PRELOAD_LEAD + xfade) void this.prepareNext()
    if (remaining <= Math.max(xfade, MICRO_FADE)) this.loopTurn(xfade, remaining)
  }

  /** Loop desligado: descarta o segmento pré-carregado. */
  dropNext(): void {
    if (this.next) this.closeSegment(this.next)
    this.next = null
  }

  /** Abre um segmento à parte (o da próxima volta do trecho), parado e mudo em `at`. Falha nele não é fatal. */
  async openAside(at: number): Promise<MediaSegment> {
    const segment = await this.openSegment('loop', 0, at)
    if (this.disposed) {
      this.closeSegment(segment)
      throw new Error('Canal descartado durante o carregamento')
    }
    this.aside.add(segment)
    return segment
  }

  closeAside(segment: MediaSegment): void {
    this.aside.delete(segment)
    this.closeSegment(segment)
  }

  /**
   * Volta do trecho: `segment` (à parte, tocando mudo e alinhado) vira o principal, na velocidade pedida.
   * A passagem de potência constante dura `duration` e acaba em `t0` (relógio do áudio): o antigo desce, o
   * novo sobe. Com a rampa em 0, o antigo, são e mudo, fica à parte e vai para `reuse` (vai e volta: ele é o
   * próximo da volta seguinte); com erro, fecha e `reuse` recebe `null`.
   */
  swapIn(segment: MediaSegment, t0: number, duration: number, reuse: (old: MediaSegment | null) => void): void {
    const old = this.current
    this.aside.delete(segment)
    if (!old || this.disposed || segment.disposed) {
      this.closeSegment(segment)
      reuse(null)
      return
    }
    segment.role = 'main'
    segment.el.playbackRate = this.requestedRate
    this.current = segment
    this.retiring.add(old)
    const now = this.opts.ctx.currentTime
    rampWithAt('equalPower', old.gain.gain, 0, duration, now, t0 - duration)
    const end = rampWithAt('equalPower', segment.gain.gain, 1, duration, now, t0 - duration)
    this.later(() => {
      const healthy = this.retiring.delete(old) && !old.disposed
      if (healthy) {
        old.role = 'loop'
        this.aside.add(old)
      } else {
        this.closeSegment(old)
      }
      reuse(healthy ? old : null)
    }, (end - now) * 1000 + 40)
  }

  /** Fecha todos os segmentos e timers. Idempotente. Só chame com o canal já mudo. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const segment of [this.current, this.next, ...this.aside, ...this.retiring]) if (segment) this.closeSegment(segment)
    this.aside.clear()
    this.retiring.clear()
    this.current = null
    this.next = null
  }

  // ------------------------------------------------------------------ interno

  private async openSegment(role: MediaSegment['role'], initialGain: number, at = this.opts.trimIn): Promise<MediaSegment> {
    const { ctx, registry, assetId, destination } = this.opts
    const url = registry.acquireUrl(assetId)
    if (!url) throw new Error('Arquivo de áudio não está carregado')
    try {
      const segment = await openMediaSegment({
        ctx,
        url,
        destination,
        at,
        initialGain,
        role,
        timeoutMs: MEDIA_READY_TIMEOUT_MS,
        video: isVideoKey(assetId),
        onError: (s) => this.onSegmentError(s),
      })
      const duration = segment.el.duration
      if (Number.isFinite(duration) && duration > 0) this.opts.onDuration(duration)
      return segment
    } catch (err) {
      registry.releaseUrl(assetId) // o segmento já saiu fechado
      throw err
    }
  }

  private closeSegment(segment: MediaSegment): void {
    if (closeMediaSegment(segment)) this.opts.registry.releaseUrl(this.opts.assetId)
  }

  private onSegmentError(segment: MediaSegment): void {
    if (segment.role === 'loop' || this.retiring.has(segment)) {
      // Segmento auxiliar: descarta; o loop (e a volta do trecho) cai no giro por "seek".
      if (this.next === segment) this.next = null
      this.aside.delete(segment)
      this.retiring.delete(segment)
      this.closeSegment(segment)
      return
    }
    this.opts.onFatal(new Error(describeMediaError(segment.el.error, isVideoElement(segment.el))))
  }

  private async prepareNext(): Promise<void> {
    this.openingNext = true
    try {
      const segment = await this.openSegment('loop', 0)
      if (this.disposed || !this.opts.isLooping() || this.next) this.closeSegment(segment)
      else this.next = segment
    } catch (err) {
      // Não fatal: sem segmento pronto, o loop gira por "seek".
      if (!this.disposed) console.warn('[GoStage] loop: pré-carga falhou', err)
    } finally {
      this.openingNext = false
    }
  }

  /** Giro por crossfade entre o segmento atual e o pré-carregado (sem o gap de um seek). */
  private loopTurn(xfade: number, remaining: number): void {
    const next = this.next
    const old = this.current
    if (!next || !old) {
      this.loopBySeek()
      return
    }
    this.busy = true
    this.next = null
    next.role = 'main'
    this.current = next
    this.retiring.add(old)
    const { ctx } = this.opts
    const now = ctx.currentTime
    const outDuration = Math.min(Math.max(xfade, MICRO_FADE), Math.max(remaining, MICRO_FADE))
    const outEnd = rampTo(old.gain.gain, 0, outDuration, now)
    next.el
      .play()
      .then(() => {
        if (!next.disposed) rampTo(next.gain.gain, 1, xfade, ctx.currentTime)
      })
      .catch((err: unknown) => this.handlePlayError(err))
    this.later(() => {
      this.retiring.delete(old)
      this.closeSegment(old)
      this.release()
    }, (outEnd - now) * 1000 + 40)
  }

  /** Giro de reserva: micro-fade, seek para o Trim In e volta. */
  private loopBySeek(): void {
    const segment = this.current
    if (!segment || this.busy) return
    this.busy = true
    this.silenceThen(segment, () => this.seekSegment(segment, this.opts.trimIn))
  }

  /** Leva o ganho do segmento a zero (micro-fade) e então executa `then`. */
  private silenceThen(segment: MediaSegment, then: () => void): void {
    const now = this.opts.ctx.currentTime
    const end = rampTo(segment.gain.gain, 0, MICRO_FADE, now)
    this.later(() => {
      if (segment.disposed || this.disposed) {
        this.release()
        return
      }
      then()
    }, (end - now) * 1000 + 5)
  }

  /** Busca com o segmento mudo; ao concluir, retoma (se o canal está rodando) e volta o ganho. */
  private seekSegment(segment: MediaSegment, position: number): void {
    let settled = false
    const onSeeked = (): void => {
      if (settled) return
      settled = true
      if (segment.disposed || this.disposed) {
        this.release()
        return
      }
      const done = (): void => {
        if (!segment.disposed) rampTo(segment.gain.gain, 1, MICRO_FADE, this.opts.ctx.currentTime)
        this.release()
      }
      if (this.opts.isRunning() && segment.el.paused) {
        segment.el
          .play()
          .then(done)
          .catch((err: unknown) => {
            this.release()
            this.handlePlayError(err)
          })
      } else {
        done()
      }
    }
    segment.el.addEventListener('seeked', onSeeked, { once: true })
    segment.el.currentTime = position
    // Rede de segurança: sem `seeked`, não deixa o canal travado em "ocupado".
    this.later(() => {
      segment.el.removeEventListener('seeked', onSeeked)
      onSeeked()
    }, SEEK_TIMEOUT_MS)
  }

  /** Fim de seek/giro: libera o deck e aplica o seek que ficou na fila, se houver. */
  private release(): void {
    this.busy = false
    const queued = this.queuedSeek
    this.queuedSeek = null
    if (queued !== null && !this.disposed) this.seek(queued)
  }

  private handlePlayError(err: unknown): void {
    // AbortError = play() interrompido por um pause()/descarte nosso: esperado.
    if (err instanceof DOMException && err.name === 'AbortError') return
    this.opts.onFatal(err)
  }

  private later(fn: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    this.timers.add(timer)
  }
}
