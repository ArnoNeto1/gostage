import { alignStep, PLAY_LEAD, SCHEDULE_LEAD } from './beatAlign'
import type { FollowPlan } from './followPlan'
import type { ChannelStatus } from './types'

/** O que a entrada alinhada usa de um disparo do roteiro (o CueChannel; nos testes, um de mentira). */
export interface EntryChannel {
  readonly status: ChannelStatus
  /** Dá para emendar a partir dele: tocando, ou no fade automático do fim do corte (não num do operador). */
  readonly followable: boolean
  /** Busca em andamento. */
  readonly seeking: boolean
  /** O start() já foi pedido. */
  readonly isStarted: boolean
  /** Onde o <audio> abriu (s, no arquivo). */
  readonly openAt: number
  /** Posição (s, no arquivo); `null` se o <audio> ainda não abriu. */
  readPosition(): number | null
  /** Começa a tocar mudo: só sobe no `enterAt`. */
  startHeld(): void
  seek(position: number): void
  /** Velocidade do <audio> (o tom fica). */
  setRate(rate: number): void
  /** Sobe de 0 a 1 em potência constante a partir de `at` (relógio do AudioContext). */
  enterAt(at: number, duration: number): void
  /** Abaixa até o fim; com `at`, a rampa só começa nesse instante. */
  fadeOut(duration: number, kind: 'manual', curve: 'equalPower', at?: number): void
  /** Para (micro-fade) e libera. */
  stop(): void
  /** A emenda pode avisar de novo (a troca pendente foi desfeita). */
  rearmFollow(): void
}

/**
 * B nestes estados: o operador abaixou, pausou ou parou (ou ela acabou, ou deu erro). A entrada sai sem
 * mexer nela e sem rearmar A: uma B que não abre seria refeita pelo aviso a cada passo.
 */
const LEFT_ALONE: ReadonlySet<ChannelStatus> = new Set<ChannelStatus>(['ended', 'error', 'stopping', 'fading', 'paused'])

/**
 * Entrada alinhada ("na batida" e "corte na batida"), um passo por vez no vigia do CuePlayer. A próxima
 * (B) abre parada antes da troca, começa muda quando a que sai (A) chega à hora dela, é alinhada a A
 * (busca e empurrão de velocidade, ainda muda) e sobe no instante exato em que A chega a `exitAt`,
 * agendado no relógio do áudio junto com a descida de A.
 * Esse agendamento é o compromisso (`SCHEDULE_LEAD` antes de B soar, `onCommit`): só a partir dele a
 * troca vale. Até lá ela está pendente, e o operador a desfaz (`abort`): se ele pausa, para ou abaixa A,
 * B para sem som e A volta a poder emendar. Se A acaba ou falha sozinha antes dele, B entra já, com a
 * troca do plano, e esse é o compromisso. Depois do compromisso, se o operador mexe em B, a entrada sai;
 * se tira A da troca agendada, B segue subindo. No fim, a velocidade de B sempre volta a 1.
 */
export class AlignedEntry {
  private readonly a: EntryChannel
  private readonly b: EntryChannel
  private readonly plan: FollowPlan
  private readonly onCommit: () => void
  private scheduled = false
  private rate = 1
  private finished = false

  constructor(a: EntryChannel, b: EntryChannel, plan: FollowPlan, onCommit: () => void) {
    this.a = a
    this.b = b
    this.plan = plan
    this.onCommit = onCommit
  }

  /** As rampas da troca já foram agendadas: ela vale (B soa daqui a no máximo `SCHEDULE_LEAD`). */
  get committed(): boolean {
    return this.scheduled
  }

  /** Desfaz a troca pendente: B para sem som, A volta a poder emendar. Depois do compromisso, não faz nada. */
  abort(): void {
    if (this.scheduled || this.finished) return
    this.finish()
    this.b.stop()
    this.a.rearmFollow()
  }

  /** Um passo (~20 ms); `now` no relógio do AudioContext. `true` = a entrada acabou. */
  tick(now: number): boolean {
    if (this.finished) return true
    const { a, b, plan } = this
    if (LEFT_ALONE.has(b.status)) return this.finish()
    if (!this.scheduled && !a.followable) {
      if (a.status !== 'ended' && a.status !== 'error') {
        // A pausou, parou ou abaixou antes do compromisso: a troca é desfeita.
        this.abort()
        return true
      }
      // A acabou ou falhou sozinha (arquivo cortado, erro de mídia; o comando do operador desfaz antes de
      // chegar aqui): B entra já, com a troca do plano, como na emenda, e esse é o compromisso.
      this.setRate(1)
      if (!b.isStarted) b.startHeld()
      b.enterAt(now, plan.crossfade)
      this.scheduled = true
      this.onCommit()
      return this.finish()
    }
    const aPosition = a.readPosition()
    if (this.scheduled && (a.status !== 'fading' || aPosition === null || aPosition < plan.exitAt - SCHEDULE_LEAD)) {
      // A saiu da troca agendada (pausou, parou, acabou ou voltou para antes do ponto): B segue subindo, sem alinhar.
      if (!b.isStarted) b.startHeld()
      return this.finish()
    }
    if (aPosition === null) return false
    // B começa quando A chega ao ponto que corresponde ao lugar onde ela abriu (o play() leva uns ms).
    if (!b.isStarted && aPosition >= plan.exitAt - (plan.startAt - b.openAt) - PLAY_LEAD) b.startHeld()
    if (!this.scheduled && aPosition >= plan.exitAt - SCHEDULE_LEAD) {
      // O compromisso (também com A já depois do ponto: t0 é agora).
      const t0 = now + Math.max(0, plan.exitAt - aPosition)
      a.fadeOut(plan.crossfade, 'manual', 'equalPower', t0)
      b.enterAt(t0, plan.crossfade)
      this.scheduled = true
      this.onCommit()
    }
    if (b.status !== 'playing') return false // B ainda carregando (ou por começar): espera o play()
    const bPosition = b.readPosition()
    if (bPosition === null) return false
    const action = alignStep({
      aPosition,
      bPosition,
      exitAt: plan.exitAt,
      startAt: plan.startAt,
      bSeeking: b.seeking,
      rate: this.rate,
    })
    if (action.kind === 'seek') b.seek(action.to)
    else if (action.kind === 'rate') this.setRate(action.rate)
    else if (action.kind === 'done') return this.finish()
    return false
  }

  private setRate(rate: number): void {
    if (rate === this.rate) return
    this.rate = rate
    this.b.setRate(rate)
  }

  private finish(): boolean {
    this.setRate(1)
    this.finished = true
    return true
  }
}
