import type { Cue } from '../domain/types'
import { clamp, MIN_VAMP } from '../domain/validation'
import { ALIGN_TOLERANCE, alignStep, PLAY_LEAD, SCHEDULE_LEAD, SEEK_THRESHOLD } from './beatAlign'
import { LOOP_PRELOAD_LEAD, MICRO_FADE } from './constants'
import type { PlayRegion } from './decisions'
import type { MediaSegment } from './mediaSegment'
import type { VampState } from './types'

// Repetir trecho (vamp): a faixa toca a introdução uma vez e repete [vampStart, vampEnd] até o TOCAR; então
// segue tocando depois de vampEnd, sem salto. A volta é exata, com a máquina das trocas na batida: o próximo
// segmento espera parado antes do fim do trecho, começa mudo na hora dele, é alinhado ao atual (busca e
// empurrão) e entra numa passagem curta agendada no relógio do áudio, acabando em vampEnd. Dois segmentos
// se revezam: o que sai da passagem, já mudo, volta a ser o próximo.

/**
 * O próximo segmento espera parado este tanto (s) antes de vampStart, mudo, mesmo antes do Trim In (só não
 * antes do começo do arquivo). Assim o trecho pode começar no Trim In e a volta continua exata; até 30 ms
 * de antes do Trim In podem soar no começo da passagem, subindo.
 */
export const VAMP_PREROLL = 0.5
/**
 * Com vampStart antes disto (s, no arquivo) não cabe o pré-rolo do próximo e a volta sai por busca (um tropeço):
 * o editor avisa. A partir de ~0,07 s as voltas já saem exatas; 0,1 s deixa folga para o vigia atrasar.
 */
export const VAMP_EXACT_FROM = 0.1
/** A passagem da volta (s): potência constante, acabando exatamente em vampEnd. */
export const VAMP_CROSSFADE = 0.03
/** Se a busca do próximo segmento não avisar que acabou, ele segue depois disto (ms). */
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
  /**
   * `segment` vira o principal; a passagem de `duration` acaba em `t0` (relógio do áudio). Depois dela, o
   * antigo, já mudo e à parte, vai para `reuse` (ou `null`, se não deu para guardá-lo).
   */
  swapIn(segment: MediaSegment, t0: number, duration: number, reuse: (old: MediaSegment | null) => void): void
  /** Busca no principal, com micro-fades (a volta de reserva). */
  seek(position: number): void
}

/** O canal dono da repetição. */
export interface VampHost {
  deck: VampDeck
  /** Onde a faixa passa a soar (s): a abertura, ou o ponto de entrada da troca na batida. Depois do trecho, nasce desligada. */
  entryAt: number
  /** A região tocada agora (a duração real pode chegar depois de o canal ser criado). */
  region(): PlayRegion
  /** Mudança de estado (a interface troca o texto do TOCAR). */
  onChange(): void
}

/** O segmento da próxima volta: parado na abertura, depois tocando mudo e alinhado ao atual. */
interface NextSegment {
  readonly segment: MediaSegment
  /** Onde ele espera, parado, a hora de começar (s, no arquivo). */
  readonly openAt: number
  started: boolean
  /** O play() resolveu: a posição anda. */
  playing: boolean
  /** Conta os play(): um que resolve depois de outro (ou depois de parar) não vale. */
  plays: number
  seeking: boolean
  seekTimer: ReturnType<typeof setTimeout> | null
  /** O fim da busca em andamento: sai junto se o segmento fecha ou para no meio dela. */
  seekDone: (() => void) | null
  /** Empurrão relativo à velocidade do atual (1, 0,9 ou 1,1). */
  nudge: number
}

/**
 * A repetição do trecho de um canal, um passo por vez no vigia dele (~20 ms).
 * - 'repeating': ao chegar em vampEnd, volta a vampStart. O próximo segmento espera parado e mudo em
 *   `max(0, vampStart − 0,5)` (aberto faltando `LOOP_PRELOAD_LEAD`, ou o que saiu da volta anterior); começa
 *   quando o atual chega a `vampEnd − (vampStart − abertura) − PLAY_LEAD`; e é alinhado a cada passo pelo
 *   `alignStep`, com as velocidades relativas à do atual (os dois andam juntos; o empurrão multiplica a do
 *   atual). Com o começo da passagem a até `SCHEDULE_LEAD`, ela é agendada para acabar em vampEnd e o próximo
 *   vira o atual (o compromisso). O que sai, depois da rampa, para na abertura e é o próximo da volta seguinte.
 * - Sem o próximo a tempo (não abriu, não tocou ou ficou a mais de `SEEK_THRESHOLD` do alvo), a volta dessa vez
 *   sai por busca no atual, com micro-fades, no fim do trecho; o próximo, se está são, para na abertura e fica.
 *   Com vampStart a menos de ~0,1 s do começo do arquivo não há pré-rolo possível: toda volta sai assim.
 * - `exit()` (o TOCAR): 'exiting'. O próximo ainda não agendado fecha e o atual segue depois de vampEnd; ao
 *   passar dele, 'off'. Uma volta já agendada acontece, e a saída vale na chegada seguinte.
 */
export class Vamp {
  private readonly vampStart: number
  private readonly vampEnd: number
  private readonly host: VampHost
  private current: VampState
  private next: NextSegment | null = null
  /** Ficha da abertura (ou do reaproveitamento) pedida por último: a que chega com outra ficha fecha o segmento. */
  private ticket = 0
  private opening = false
  /** Sem o próximo a tempo: a volta desta vez sai por busca, no fim do trecho. */
  private bySeek = false
  private laps = 0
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
    this.current = window && host.entryAt < window.end ? 'repeating' : 'off'
  }

  get state(): VampState {
    return this.current
  }

  /** Voltas dadas, exatas ou por busca (a entrada alinhada não empurra o salto de uma delas). */
  get turns(): number {
    return this.laps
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

  /** A repetição acaba de vez: o operador abaixou e parou ou parou a faixa, ou ligou o Repetir nela (o Abaixar sem parar não). */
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

  /** Onde o próximo espera parado: meio segundo antes do trecho, sem passar do começo do arquivo. */
  private openingOf(window: VampWindow): number {
    return Math.max(0, window.start - VAMP_PREROLL)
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
        this.laps++
        this.host.deck.seek(window.start)
      }
      return
    }
    const next = this.next
    if (!next) {
      if (!this.opening && remaining <= LOOP_PRELOAD_LEAD) this.open(this.openingOf(window))
      return
    }
    if (!next.started) {
      if (!next.seeking && aPosition >= window.end - (window.start - next.openAt) - PLAY_LEAD) this.start(next)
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
      this.seekNext(next, Math.max(0, action.to))
    } else if (action.kind === 'rate') {
      next.nudge = action.rate
      this.followRate(next)
    }
  }

  /** O próximo pode entrar: tocando, sem busca e perto o bastante do alvo (o resto do erro some na passagem). */
  private ready(next: NextSegment, aPosition: number, window: VampWindow): boolean {
    if (!next.playing || next.seeking) return false
    return Math.abs(this.offset(next, aPosition, window)) <= SEEK_THRESHOLD
  }

  /** Quanto o próximo está adiantado (+) ou atrasado (−) em relação ao alvo (s). */
  private offset(next: NextSegment, aPosition: number, window: VampWindow): number {
    return next.segment.el.currentTime - (window.start + aPosition - window.end)
  }

  /**
   * O compromisso: a passagem agendada acaba quando o atual chega a vampEnd, e o próximo vira o atual. O
   * atual de agora, depois da passagem (já mudo), volta como o próximo da volta seguinte (vai e volta).
   */
  private commit(now: number, aPosition: number, window: VampWindow, next: NextSegment): void {
    const offset = this.offset(next, aPosition, window)
    if (Math.abs(offset) > ALIGN_TOLERANCE) {
      console.warn(`[GoStage] repetir trecho: volta com o próximo a ${Math.round(offset * 1000)} ms do alvo`)
    }
    this.next = null
    this.clearSeek(next)
    this.laps++
    const ticket = ++this.ticket
    this.opening = true
    // No relógio do áudio: o atual anda `rate` s de arquivo por segundo.
    const t0 = now + Math.max(0, window.end - aPosition) / this.host.deck.rate
    this.host.deck.swapIn(next.segment, t0, VAMP_CROSSFADE, (old) => this.reuse(old, ticket))
  }

  /** O segmento que saiu da passagem (mudo) volta como o próximo, parado na abertura. Sem ele, o vigia abre um novo. */
  private reuse(old: MediaSegment | null, ticket: number): void {
    if (ticket === this.ticket && !this.disposed) {
      this.opening = false
      const window = this.window()
      if (old && window) {
        this.next = this.record(old, this.openingOf(window))
        this.park(this.next)
        return
      }
    }
    if (old) this.host.deck.closeAside(old)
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
        this.next = this.record(segment, at)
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

  private record(segment: MediaSegment, openAt: number): NextSegment {
    return { segment, openAt, started: false, playing: false, plays: 0, seeking: false, seekTimer: null, seekDone: null, nudge: 1 }
  }

  /** O próximo para e espera na abertura, mudo e sem empurrão: o que saiu da passagem, ou o que não serviu nesta volta. */
  private park(next: NextSegment): void {
    next.started = false
    next.playing = false
    next.nudge = 1
    next.segment.el.pause()
    this.seekNext(next, next.openAt)
  }

  /** Começa mudo, na velocidade do atual. */
  private start(next: NextSegment): void {
    next.started = true
    const play = ++next.plays
    this.followRate(next)
    next.segment.el.play().then(
      () => {
        if (next.started && next.plays === play) next.playing = true
      },
      (err: unknown) => {
        // AbortError = parado ou fechado por nós (pausa, busca, saída): esperado. Outro erro: a volta desta vez sai por busca.
        if (this.next === next && next.plays === play && !(err instanceof DOMException && err.name === 'AbortError')) this.miss()
      },
    )
  }

  /** O próximo anda na velocidade do atual (que pode estar voltando a 1 depois de uma troca na batida), vezes o empurrão. */
  private followRate(next: NextSegment): void {
    const rate = this.host.deck.rate * next.nudge
    if (next.segment.el.playbackRate !== rate) next.segment.el.playbackRate = rate
  }

  /** Busca no próximo (mudo: sem micro-fade). Ele espera o `seeked`, ou o prazo. */
  private seekNext(next: NextSegment, to: number): void {
    this.clearSeek(next)
    const done = (): void => this.clearSeek(next)
    next.seeking = true
    next.seekDone = done
    next.seekTimer = setTimeout(done, SEEK_TIMEOUT_MS)
    next.segment.el.addEventListener('seeked', done)
    next.segment.el.currentTime = to
  }

  private clearSeek(next: NextSegment): void {
    if (next.seekTimer !== null) clearTimeout(next.seekTimer)
    if (next.seekDone) next.segment.el.removeEventListener('seeked', next.seekDone)
    next.seekTimer = null
    next.seekDone = null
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

  /**
   * Sem a volta exata desta vez: ela sai por busca. O próximo, se está são, para na abertura e fica para a
   * seguinte; um que ainda está abrindo também fica (chega e espera). Só o que deu erro fecha.
   */
  private miss(): void {
    const next = this.next
    if (next?.segment.disposed) this.drop()
    else if (next) this.park(next)
    this.bySeek = true
  }

  private set(state: VampState): void {
    if (this.current === state) return
    this.current = state
    this.host.onChange()
  }
}
