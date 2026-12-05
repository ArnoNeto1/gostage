import type { Cue } from '../domain/types'
import { clamp, MIN_VAMP } from '../domain/validation'
import { alignStep, PLAY_LEAD, SCHEDULE_LEAD, SEEK_THRESHOLD } from './beatAlign'
import { LOOP_PRELOAD_LEAD, MICRO_FADE } from './constants'
import type { PlayRegion } from './decisions'
import type { MediaSegment } from './mediaSegment'
import type { VampState } from './types'

// Repetir trecho (vamp): a faixa toca a introdução uma vez e repete [vampStart, vampEnd] até o TOCAR; então
// segue tocando depois de vampEnd, sem salto. A volta é exata, com a máquina das trocas na batida: o próximo
// segmento abre parado antes do fim do trecho, começa mudo na hora dele, é alinhado ao atual (busca e
// empurrão) e entra numa passagem curta agendada no relógio do áudio, acabando em vampEnd.

/** O próximo segmento abre parado este tanto (s) antes de vampStart, sem passar do Trim In. */
export const VAMP_PREROLL = 0.5
/** A passagem da volta (s): potência constante, acabando exatamente em vampEnd. */
export const VAMP_CROSSFADE = 0.03
/** Se a busca do próximo segmento não avisar que acabou, o alinhamento segue depois disto (ms). */
const SEEK_TIMEOUT_MS = 1500
/** Folga na conta do trecho mínimo, a mesma do editor (décimos não são exatos em ponto flutuante). */
const EPSILON = 1e-6

export interface VampWindow {
  start: number
  end: number
}

/**
 * O trecho que repete, preso à região tocada [Trim In, Trim Out ?? duração]: um evento carregado ou
 * importado pode trazer vampEnd além do fim real do arquivo. Menor que `MIN_VAMP` depois disso: `null`.
 */
export function vampWindow(vampStart: number, vampEnd: number, region: PlayRegion): VampWindow | null {
  const start = clamp(vampStart, region.start, region.end)
  const end = clamp(vampEnd, region.start, region.end)
  return end - start >= MIN_VAMP - EPSILON ? { start, end } : null
}

/** O que a repetição usa do deck do canal (o SegmentDeck). */
export interface VampDeck {
  /** Velocidade pedida para o segmento principal (o tom fica). */
  readonly rate: number
  /** Abre um segmento à parte, parado e mudo em `at`. */
  openAside(at: number): Promise<MediaSegment>
  closeAside(segment: MediaSegment): void
  /** `segment` vira o principal; a passagem de `duration` acaba em `t0` (relógio do áudio). */
  swapIn(segment: MediaSegment, t0: number, duration: number): void
  /** Busca no principal, com micro-fades (a volta de reserva). */
  seek(position: number): void
}

/** O canal dono da repetição. */
export interface VampHost {
  deck: VampDeck
  /** O próximo segmento nunca abre antes do Trim In. */
  trimIn: number
  /** Onde o canal abre (s): depois do fim do trecho, a repetição já nasce desligada. */
  openAt: number
  /** A região tocada agora (a duração real pode chegar depois de o canal ser criado). */
  region(): PlayRegion
  /** Mudança de estado (a interface troca o texto do TOCAR). */
  onChange(): void
}

/** O segmento da próxima volta: aberto parado, depois tocando mudo e alinhado ao atual. */
interface NextSegment {
  readonly segment: MediaSegment
  readonly openAt: number
  started: boolean
  /** O play() resolveu: a posição anda. */
  playing: boolean
  seeking: boolean
  seekTimer: ReturnType<typeof setTimeout> | null
  /** Empurrão relativo à velocidade do atual (1, 0,9 ou 1,1). */
  nudge: number
}

/**
 * A repetição do trecho de um canal, um passo por vez no vigia dele (~20 ms).
 * - 'repeating': ao chegar em vampEnd, volta a vampStart. Faltando `LOOP_PRELOAD_LEAD`, o próximo segmento
 *   abre parado em `max(Trim In, vampStart − 0,5)`; começa mudo quando o atual chega a
 *   `vampEnd − (vampStart − abertura) − PLAY_LEAD`; e é alinhado a cada passo pelo `alignStep`, com as
 *   velocidades relativas à do atual (os dois andam juntos; o empurrão multiplica a do atual). Com o começo
 *   da passagem a até `SCHEDULE_LEAD`, ela é agendada para acabar em vampEnd e o próximo vira o atual (o
 *   compromisso).
 * - Sem o próximo a tempo (não abriu, não tocou ou ficou a mais de `SEEK_THRESHOLD` do alvo), a volta
 *   dessa vez sai por busca no atual, com micro-fades, no fim do trecho.
 * - `exit()` (o TOCAR): 'exiting'. O próximo ainda não agendado fecha e o atual segue depois de vampEnd; ao
 *   passar dele, 'off'. Uma volta já agendada acontece, e a saída vale na chegada seguinte.
 */
export class Vamp {
  private readonly vampStart: number
  private readonly vampEnd: number
  private readonly host: VampHost
  private current: VampState
  private next: NextSegment | null = null
  /** Ficha da abertura pedida por último: a que chega com outra ficha fecha o segmento. */
  private ticket = 0
  private opening = false
  /** Sem o próximo a tempo: a volta desta vez sai por busca, no fim do trecho. */
  private bySeek = false
  private disposed = false

  /** A repetição da faixa (`null` = ela não repete trecho). */
  static of(cue: Pick<Cue, 'vamp' | 'vampStart' | 'vampEnd'>, host: VampHost): Vamp | null {
    return cue.vamp ? new Vamp(cue.vampStart, cue.vampEnd, host) : null
  }

  private constructor(vampStart: number, vampEnd: number, host: VampHost) {
    this.vampStart = vampStart
    this.vampEnd = vampEnd
    this.host = host
    const window = this.window()
    this.current = window && host.openAt < window.end ? 'repeating' : 'off'
  }

  get state(): VampState {
    return this.current
  }

  /** Um passo do vigia, com o canal tocando e o atual em `position`. Devolve o estado depois do passo. */
  tick(now: number, position: number): VampState {
    if (this.current === 'off') return 'off'
    const window = this.window()
    if (!window) this.off()
    else if (this.current === 'repeating') this.lap(now, position, window)
    else if (position >= window.end) this.set('off')
    return this.current
  }

  /** O TOCAR: sai da repetição. Uma volta já agendada acontece; senão o próximo fecha e o atual segue depois de vampEnd. */
  exit(): void {
    if (this.current !== 'repeating') return
    this.reset()
    this.set('exiting')
  }

  /** Busca do operador (já presa à região): depois de vampEnd, a repetição acaba; antes, continua, sem o próximo já aberto. */
  seek(target: number): void {
    if (this.current === 'off') return
    this.reset()
    const window = this.window()
    if (!window || target >= window.end) this.set('off')
  }

  /** Pausa: o estado fica; o próximo ainda não agendado fecha, e a volta se refaz ao retomar. */
  pause(): void {
    this.reset()
  }

  /** A repetição acaba de vez: o operador abaixou ou parou a faixa, ou ligou o Repetir nela. */
  off(): void {
    this.reset()
    this.set('off')
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  // ------------------------------------------------------------------ interno

  private window(): VampWindow | null {
    return vampWindow(this.vampStart, this.vampEnd, this.host.region())
  }

  /**
   * Um passo da volta: abre, começa, alinha e agenda; sem o próximo a tempo, a volta por busca. A passagem
   * acaba em vampEnd, então começa `VAMP_CROSSFADE` antes: ela é agendada quando o começo dela está a até
   * `SCHEDULE_LEAD` de relógio (dois passos do vigia), para caber inteira no futuro.
   */
  private lap(now: number, aPosition: number, window: VampWindow): void {
    const remaining = window.end - aPosition
    // Erro de mídia no próximo (o deck já o fechou): a volta desta vez sai por busca.
    if (this.next?.segment.disposed) this.miss()
    if (!this.bySeek && remaining / this.host.deck.rate <= SCHEDULE_LEAD + VAMP_CROSSFADE) {
      const next = this.next
      if (next && this.ready(next, aPosition, window)) {
        this.commit(now, aPosition, window, next)
        return
      }
      this.miss()
    }
    if (this.bySeek) {
      if (remaining <= MICRO_FADE) {
        this.bySeek = false
        this.host.deck.seek(window.start)
      }
      return
    }
    const next = this.next
    if (!next) {
      if (!this.opening && remaining <= LOOP_PRELOAD_LEAD) this.open(Math.max(this.host.trimIn, window.start - VAMP_PREROLL))
      return
    }
    if (!next.started) {
      if (aPosition >= window.end - (window.start - next.openAt) - PLAY_LEAD) this.start(next)
      return
    }
    this.followRate(next)
    if (!next.playing) return
    const action = alignStep({
      aPosition,
      bPosition: next.segment.el.currentTime,
      exitAt: window.end,
      startAt: window.start,
      bSeeking: next.seeking,
      rate: next.nudge,
    })
    if (action.kind === 'seek') {
      this.seekNext(next, Math.max(this.host.trimIn, action.to))
    } else if (action.kind === 'rate') {
      next.nudge = action.rate
      this.followRate(next)
    }
  }

  /** O próximo pode entrar: tocando, sem busca e perto o bastante do alvo (o resto do erro some na passagem). */
  private ready(next: NextSegment, aPosition: number, window: VampWindow): boolean {
    if (!next.playing || next.seeking) return false
    const target = window.start + (aPosition - window.end)
    return Math.abs(next.segment.el.currentTime - target) <= SEEK_THRESHOLD
  }

  /** O compromisso: a passagem agendada acaba quando o atual chega a vampEnd, e o próximo vira o atual. */
  private commit(now: number, aPosition: number, window: VampWindow, next: NextSegment): void {
    this.next = null
    this.clearSeek(next)
    // No relógio do áudio: o atual anda `rate` s de arquivo por segundo.
    const t0 = now + Math.max(0, window.end - aPosition) / this.host.deck.rate
    this.host.deck.swapIn(next.segment, t0, VAMP_CROSSFADE)
  }

  private open(at: number): void {
    const ticket = ++this.ticket
    this.opening = true
    this.host.deck.openAside(at).then(
      (segment) => {
        if (ticket !== this.ticket || this.disposed) {
          this.host.deck.closeAside(segment)
          return
        }
        this.opening = false
        this.next = { segment, openAt: at, started: false, playing: false, seeking: false, seekTimer: null, nudge: 1 }
      },
      (err: unknown) => {
        if (ticket !== this.ticket || this.disposed) return
        this.opening = false
        // Não fatal: sem o próximo, a volta desta vez sai por busca.
        console.warn('[GoStage] repetir trecho: o próximo segmento não abriu', err)
        this.bySeek = true
      },
    )
  }

  /** Começa mudo, na velocidade do atual. */
  private start(next: NextSegment): void {
    next.started = true
    this.followRate(next)
    next.segment.el.play().then(
      () => {
        next.playing = true
      },
      (err: unknown) => {
        // AbortError = fechado por nós (pausa, busca, saída): esperado. Outro erro: a volta desta vez sai por busca.
        if (this.next === next && !(err instanceof DOMException && err.name === 'AbortError')) this.miss()
      },
    )
  }

  /** O próximo anda na velocidade do atual (que pode estar voltando a 1 depois de uma troca na batida), vezes o empurrão. */
  private followRate(next: NextSegment): void {
    const rate = this.host.deck.rate * next.nudge
    if (next.segment.el.playbackRate !== rate) next.segment.el.playbackRate = rate
  }

  /** Busca no próximo (mudo: sem micro-fade). O alinhamento espera o `seeked`, ou o prazo. */
  private seekNext(next: NextSegment, to: number): void {
    const el = next.segment.el
    const done = (): void => {
      el.removeEventListener('seeked', done)
      this.clearSeek(next)
    }
    next.seeking = true
    next.seekTimer = setTimeout(done, SEEK_TIMEOUT_MS)
    el.addEventListener('seeked', done, { once: true })
    el.currentTime = to
  }

  private clearSeek(next: NextSegment): void {
    if (next.seekTimer !== null) clearTimeout(next.seekTimer)
    next.seekTimer = null
    next.seeking = false
  }

  /** Fecha o próximo ainda não agendado (e esquece o que estiver abrindo) e a volta por busca pendente. */
  private reset(): void {
    this.drop()
    this.bySeek = false
  }

  private drop(): void {
    this.ticket++
    this.opening = false
    const next = this.next
    this.next = null
    if (!next) return
    this.clearSeek(next)
    this.host.deck.closeAside(next.segment)
  }

  /** Sem o próximo a tempo: ele fecha, e a volta desta vez sai por busca. */
  private miss(): void {
    this.drop()
    this.bySeek = true
  }

  private set(state: VampState): void {
    if (this.current === state) return
    this.current = state
    this.host.onChange()
  }
}
