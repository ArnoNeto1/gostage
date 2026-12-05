import { alignStep, PLAY_LEAD, SCHEDULE_LEAD } from './beatAlign'
import type { FollowPlan } from './followPlan'
import type { ChannelStatus } from './types'

/** O que a entrada alinhada usa de um disparo do roteiro (o CueChannel; nos testes, um de mentira). */
export interface EntryChannel {
  readonly status: ChannelStatus
  /** Dá para emendar a partir dele: tocando, ou no fade automático do fim do corte (não num do operador); nem muda ou pausada pelo Abaixar. */
  readonly followable: boolean
  /** Busca em andamento. */
  readonly seeking: boolean
  /** O start() já foi pedido. */
  readonly isStarted: boolean
  /** Onde o <audio> abriu (s, no arquivo). */
  readonly openAt: number
  /** Voltas do Repetir trecho que ela já deu (o salto de uma delas é da música, não erro de alinhamento). */
  readonly vampTurns: number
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

/** Com o andamento igualado, a velocidade de B volta da base a 1 em linha reta neste tempo (s), depois que A sai da troca. */
const RATE_RETURN_SECONDS = 8

/**
 * Entrada alinhada ("na batida" e "corte na batida"), um passo por vez no vigia do CuePlayer. A próxima
 * (B) abre parada antes da troca, começa muda quando a que sai (A) chega à hora dela, é alinhada a A
 * (busca e empurrão de velocidade, ainda muda) e sobe no instante exato em que A chega a `exitAt`,
 * agendado no relógio do áudio junto com a descida de A.
 * Esse agendamento é o compromisso (`SCHEDULE_LEAD` antes de B soar, `onCommit`): só a partir dele a
 * troca vale. Até lá ela está pendente, e o operador a desfaz (`abort`): se ele pausa, para ou abaixa e para A
 * (ou a abaixa muda ou em pausa; no fundo, a troca segue), B para sem som e A volta a poder emendar. Se A acaba ou falha sozinha antes dele, B entra já, com a
 * troca do plano, e esse é o compromisso. Depois do compromisso, se o operador mexe em B, a entrada sai;
 * se tira A da troca agendada, B segue subindo. No fim, a velocidade de B sempre volta a 1.
 * Com o andamento igualado (`plan.rate` ≠ 1), B toca na velocidade base `plan.rate` desde que começa, e
 * o empurrão é relativo a ela. Alinhada, B fica nela até A sair da troca (a descida acabou, ou o operador
 * a tirou); então a velocidade volta a 1 em `RATE_RETURN_SECONDS`, um passo por vez, e só aí a entrada
 * acaba. Qualquer fim antes disso (desfazer, o resgate, o operador mexer em B) põe a velocidade em 1 na hora.
 */
export class AlignedEntry {
  private readonly a: EntryChannel
  private readonly b: EntryChannel
  private readonly plan: FollowPlan
  private readonly onCommit: () => void
  /** As voltas do Repetir trecho de B quando a entrada começou. */
  private readonly bTurns: number
  private scheduled = false
  private rate = 1
  /** O alinhamento acabou com o andamento igualado: B fica na velocidade base até A sair da troca. */
  private holding = false
  /** Quando (relógio do AudioContext) a velocidade de B começou a voltar a 1; `null` = ainda não. */
  private returnFrom: number | null = null
  private finished = false

  constructor(a: EntryChannel, b: EntryChannel, plan: FollowPlan, onCommit: () => void) {
    this.a = a
    this.b = b
    this.plan = plan
    this.onCommit = onCommit
    this.bTurns = b.vampTurns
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
    if (this.returnFrom !== null) return this.returnStep(now, this.returnFrom)
    // B deu uma volta do Repetir trecho depois do compromisso: o salto é da música. A entrada acaba sem empurrá-lo
    // (com o andamento igualado, a velocidade volta a 1 aos poucos, como quando A sai da troca).
    if (this.scheduled && b.vampTurns !== this.bTurns) return this.release(now)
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
      // A saiu da troca agendada (pausou, parou, acabou ou voltou para antes do ponto): B segue subindo, sem
      // alinhar (com o andamento igualado, a velocidade dela volta a 1 aos poucos).
      if (!b.isStarted) this.startB()
      return this.release(now)
    }
    if (this.holding || aPosition === null) return false
    // B começa quando A chega ao ponto que corresponde ao lugar onde ela abriu (na velocidade base; o play() leva uns ms).
    if (!b.isStarted && aPosition >= plan.exitAt - (plan.startAt - b.openAt) / plan.rate - PLAY_LEAD) this.startB()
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
      baseRate: plan.rate,
    })
    if (action.kind === 'seek') b.seek(action.to)
    else if (action.kind === 'rate') this.setRate(action.rate)
    else if (action.kind === 'done') return this.hold()
    return false
  }

  /** B começa muda, já na velocidade base. */
  private startB(): void {
    this.b.startHeld()
    this.setRate(this.plan.rate)
  }

  /** O alinhamento acabou. Sem o andamento igualado, a entrada também; com ele, B fica na base até A sair da troca. */
  private hold(): boolean {
    if (this.plan.rate === 1) return this.finish()
    this.setRate(this.plan.rate)
    this.holding = true
    return false
  }

  /** A saiu da troca. Sem o andamento igualado, a entrada acaba; com ele, a velocidade de B começa a voltar a 1. */
  private release(now: number): boolean {
    if (this.plan.rate === 1) return this.finish()
    this.returnFrom = now
    return this.returnStep(now, now)
  }

  /** Um passo da volta: da base a 1, em linha reta desde `from`; passado `RATE_RETURN_SECONDS`, a entrada acaba (em 1). */
  private returnStep(now: number, from: number): boolean {
    const progress = (now - from) / RATE_RETURN_SECONDS
    if (progress >= 1) return this.finish()
    this.setRate(this.plan.rate + (1 - this.plan.rate) * progress)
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
