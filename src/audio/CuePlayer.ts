import type { Cue, EqBands, LowerMode } from '../domain/types'
import { AlignedEntry } from './alignedEntry'
import type { AssetRegistry } from './AssetRegistry'
import { CUE_DEBOUNCE_MS } from './constants'
import { CueChannel, type ChannelHooks } from './CueChannel'
import { PREVIEW_PREFIX, createTriggerGuard, isPreviewId, planTransition, type OthersFade } from './decisions'
import { isAlignedPlan, type FollowDue, type FollowPlan } from './followPlan'
import { hasPlayableMedia, mediaKeyOf, missingMediaText } from './mediaSource'
import { createChannelTiming, type ChannelInfo, type ChannelTiming, type EngineNotice } from './types'

const standbyKey = (cue: Cue): string => `${cue.id}|${mediaKeyOf(cue) ?? ''}|${cue.trimIn}`

/** A pré-armada (aberta no Trim In) serve à emenda com plano se o plano parte até este tanto do Trim In (s). */
const STANDBY_START_TOLERANCE = 0.02

export interface CuePlayerOptions {
  ctx: AudioContext
  output: AudioNode
  registry: AssetRegistry
  /** Crossfade de loop vigente (vem das settings do projeto). */
  loopCrossfade(): number
  onChange(): void
  notice(level: EngineNotice['level'], message: string, refId?: string): void
  /** Hora de emendar na próxima (quem decide se a próxima entra é o controlador). */
  onFollowDue(cueId: string, channelId: string, due: FollowDue): void
  /** Troca alinhada confirmada (o compromisso): a próxima já aparece e soa no ponto da troca. */
  onFollowCommitted(cueId: string): void
  /** Um disparo acabou: sozinho (fim do corte, falha) ou cortado por um comando (`cut`). Vem fora do vigia. */
  onChannelEnded?(cueId: string, channelId: string, cut: boolean): void
}

/** Troca alinhada em andamento: o canal que sai (A) e o que entra (B). */
interface AlignedPair {
  from: string
  to: CueChannel
}

/** Disparo por "Emendar na próxima": a faixa que está terminando sai junto, na mesma duração. */
export interface FollowStart {
  from: string
  crossfade: number
  /** Troca inteligente: a próxima começa em `plan.startAt` em vez do Trim In. */
  plan?: FollowPlan | null
}

/**
 * Bus A — roteiro. Cada disparo vira um CueChannel independente (sobreposição real).
 * Cuida da pré-armação da próxima cue, das transições e da proteção contra clique duplo.
 */
export class CuePlayer {
  private readonly opts: CuePlayerOptions
  private readonly channels = new Map<string, CueChannel>()
  /** Entradas alinhadas em andamento (na batida e corte na batida), um passo por vez no vigia. */
  private readonly entries = new Map<AlignedEntry, AlignedPair>()
  /** A próxima de uma troca alinhada ainda pendente: toca muda e fica fora de `infos`/`activeCount`/`positionOf`. */
  private readonly hidden = new Set<CueChannel>()
  /** Disparos que um comando cortou (parar, abaixar e parar, transição): o aviso de fim diz que foi corte. */
  private readonly cut = new Set<string>()
  private standby: { key: string; channel: CueChannel } | null = null
  private readonly guard = createTriggerGuard(CUE_DEBOUNCE_MS)
  private readonly scratch = createChannelTiming()
  private readonly hooks: ChannelHooks = {
    onChange: () => this.opts.onChange(),
    onEnded: (ch) => this.forget(ch),
    onError: (ch, message) => {
      this.forget(ch)
      this.opts.notice('error', `"${ch.name}": ${message}`, ch.cueId)
    },
    // Fora do watchdog: a emenda dispara outra faixa, e o tick ainda está percorrendo os canais.
    onFollow: (ch, due) => queueMicrotask(() => this.opts.onFollowDue(ch.cueId, ch.id, due)),
  }

  constructor(opts: CuePlayerOptions) {
    this.opts = opts
  }

  get armedCueId(): string | null {
    return this.standby?.channel.cueId ?? null
  }

  get(id: string): CueChannel | undefined {
    return this.channels.get(id)
  }

  /**
   * Pré-carrega uma cue (elemento pronto no Trim In, mudo) para o próximo GO sair na hora. `null` desarma.
   * A seleção foi para outra faixa: a troca alinhada pendente para uma que não é esta é desfeita.
   * `scope`: só as pendentes cuja próxima ele aceita (a mesma lista); sem ele, todas.
   */
  arm(cue: Cue | null, scope?: (cueId: string) => boolean): void {
    this.cancelPending((pair) => pair.to.cueId !== cue?.id && (scope?.(pair.to.cueId) ?? true))
    const key = cue && mediaKeyOf(cue) ? standbyKey(cue) : null
    if (this.standby && this.standby.key === key) return
    this.disposeStandby()
    if (!cue || !key || !hasPlayableMedia(cue, this.opts.registry)) {
      this.opts.onChange()
      return
    }
    const channel = this.createChannel(cue)
    this.standby = { key, channel }
    channel.prepare().catch(() => {
      // Pré-carga falhou: o GO tenta de novo do zero (erro de mídia já foi avisado pelo canal).
      if (this.standby?.channel === channel) this.disposeStandby()
    })
    this.opts.onChange()
  }

  /**
   * Dispara uma cue: aplica a transição configurada (só no roteiro, nunca nos pads) e a
   * proteção de 400 ms contra clique duplo. Retorna o id do canal, ou `null` se não disparou.
   * Com `follow` (emenda), entra com transição cruzada contra a faixa que está terminando; com o
   * plano da troca inteligente, a partir de `plan.startAt` (a pré-armada só serve se ele cai no Trim In).
   * Na batida e no corte na batida, a entrada é alinhada (`alignEntry`): fica pendente e escondida, e a
   * proteção e a transição dela só valem no compromisso. O disparo manual (sem `follow`) desfaz as pendentes
   * (com `scope`, só aquelas cuja próxima ele aceita: as da mesma lista).
   * A prévia do editor fica fora da proteção: ela sempre substitui a anterior (a PreviewOutput
   * para a outra antes), então dois cliques rápidos tocam o segundo em vez de calar os dois.
   * `from`: abre neste ponto do arquivo em vez do Trim In ("Ouvir a volta": perto do fim do trecho).
   * Emenda saindo do fundo (a que sai abaixada no 'fundo'): a próxima entra no mesmo fundo. O TOCAR manual, não.
   */
  play(cue: Cue, follow?: FollowStart, from?: number, scope?: (cueId: string) => boolean): string | null {
    if (!follow) this.cancelPending((pair) => scope?.(pair.to.cueId) ?? true)
    if (!hasPlayableMedia(cue, this.opts.registry)) {
      this.opts.notice('error', missingMediaText(cue), cue.id)
      return null
    }
    if (follow?.plan && isAlignedPlan(follow.plan)) return this.alignEntry(cue, follow, follow.plan)
    if (!isPreviewId(cue.id) && !this.guard(cue.id)) return null

    const plan = planTransition(cue)
    // Transição cruzada (opção da faixa ou emenda): curva de potência constante, sem queda de volume no meio.
    const crossfade = plan.others.kind === 'fixed'
    this.fadeOthers(plan.others, follow?.from)

    let channel: CueChannel
    const standby = this.standby
    const startAt = follow?.plan?.startAt ?? from
    const fromTrimIn = startAt === undefined || Math.abs(startAt - cue.trimIn) <= STANDBY_START_TOLERANCE
    if (standby && standby.key === standbyKey(cue) && !standby.channel.isDisposed && fromTrimIn) {
      this.standby = null
      channel = standby.channel
      channel.refresh(cue, this.opts.loopCrossfade(), this.opts.registry.levelingGain(channel.assetId))
    } else {
      channel = this.createChannel(cue, startAt)
    }
    this.channels.set(channel.id, channel)
    // Antes do start: o ganho do Abaixar da próxima já está no fundo quando ela começa a soar.
    const leaving = follow ? this.channels.get(follow.from) : undefined
    if (leaving) channel.inheritFundo(leaving)
    void channel.start(follow ? follow.crossfade : plan.fadeIn, follow || crossfade ? 'equalPower' : 'linear')
    if (follow) this.channels.get(follow.from)?.fadeOut(follow.crossfade, 'manual', 'equalPower')
    this.opts.onChange()
    return channel.id
  }

  stopCue(cueId: string): void {
    this.stopMatching((id) => id === cueId)
  }

  stopMatching(predicate: (cueId: string) => boolean): void {
    for (const ch of this.channels.values()) {
      if (!predicate(ch.cueId)) continue
      this.cut.add(ch.id)
      ch.stop()
    }
  }

  /** O disparo vai sair por um comando (⏹, Abaixar e parar): o aviso de fim dele diz que foi corte. */
  markCut(channelId: string): void {
    if (this.channels.has(channelId)) this.cut.add(channelId)
  }

  /** Comando do operador num canal (pausar, continuar, pular, Repetir, abaixar e parar, parar): desfaz as trocas pendentes que saem dele. */
  touch(channelId: string): void {
    this.cancelPending((pair) => pair.from === channelId)
  }

  /** Posição (s) do disparo mais recente desta cue ou da prévia dela; `null` se não está tocando. */
  positionOf(cueId: string): number | null {
    let latest: CueChannel | undefined
    for (const ch of this.channels.values()) {
      if (!ch.isActive || this.hidden.has(ch)) continue
      if (ch.cueId === cueId || ch.cueId === `${PREVIEW_PREFIX}${cueId}`) latest = ch
    }
    return latest ? latest.readTiming(this.scratch).position : null
  }

  /** Preenche os tempos do canal (sem alocar). `false` se o canal não existe. */
  readTiming(id: string, out: ChannelTiming): boolean {
    const ch = this.channels.get(id) ?? (this.standby?.channel.id === id ? this.standby.channel : undefined)
    if (!ch) return false
    ch.readTiming(out)
    return true
  }

  /** Abaixar e parar tudo: antes, desfaz as trocas pendentes (a próxima, muda, só para). */
  fadeAll(duration: number): void {
    this.cancelPending()
    for (const ch of this.channels.values()) {
      this.cut.add(ch.id)
      ch.fadeOut(duration)
    }
  }

  /**
   * Abaixar tudo sem parar, no jeito do ajuste. A próxima escondida de uma troca pendente fica de fora: no fundo,
   * a troca segue e ela herda o fundo da que sai no compromisso; com a que sai muda ou pausando, a troca se desfaz.
   */
  lowerAll(mode: LowerMode, level: number, duration: number): void {
    for (const ch of this.channels.values()) if (!this.hidden.has(ch)) ch.lower(mode, level, duration)
  }

  /** Subir tudo: as abaixadas voltam ao volume normal (as pausadas pelo Abaixar retomam). */
  raiseAll(duration: number): void {
    for (const ch of this.channels.values()) ch.raise(duration)
  }

  /** O volume do fundo mudou nos ajustes: as faixas no fundo vão a ele já, em rampa curta. */
  setLowerLevel(level: number): void {
    for (const ch of this.channels.values()) ch.relevel(level)
  }

  /** "Nivelar o volume das músicas" mudou: cada faixa (e a pré-armada) vai ao ganho novo, em rampa. */
  refreshLeveling(): void {
    const registry = this.opts.registry
    for (const ch of this.channels.values()) ch.setLeveling(registry.levelingGain(ch.assetId))
    this.standby?.channel.setLeveling(registry.levelingGain(this.standby.channel.assetId))
  }

  /** Plano da troca inteligente de um disparo (`null` = a emenda de hoje, faltando N s). */
  setFollowPlan(channelId: string, plan: FollowPlan | null): void {
    this.channels.get(channelId)?.setFollowPlan(plan)
  }

  /** Equalizador de uma faixa mudou: os disparos dela, a prévia dela e a pré-armada vão aos ganhos novos. */
  setCueEq(cueId: string, eq: EqBands): void {
    const previewId = `${PREVIEW_PREFIX}${cueId}`
    for (const ch of this.channels.values()) if (ch.cueId === cueId || ch.cueId === previewId) ch.setEq(eq)
    if (this.standby?.channel.cueId === cueId) this.standby.channel.setEq(eq)
  }

  /** Stop (micro-fade 20 ms) em todos, desfeitas antes as trocas pendentes. Cada canal isolado: uma falha não impede os outros. */
  stopAll(): void {
    this.cancelPending()
    // Apagar do Map durante a iteração é seguro em JS (canais que terminam na hora saem do Map).
    for (const ch of this.channels.values()) {
      this.cut.add(ch.id)
      try {
        ch.stop()
      } catch (err) {
        console.error('[GoStage] stop: canal', err)
      }
    }
  }

  tick(now: number): void {
    for (const ch of this.channels.values()) {
      try {
        ch.tick(now)
      } catch (err) {
        console.error('[GoStage] watchdog', err)
      }
    }
    for (const [entry, pair] of this.entries) {
      try {
        if (entry.tick(now)) this.entries.delete(entry)
      } catch (err) {
        this.entries.delete(entry)
        console.error('[GoStage] entrada alinhada', err)
        // Pendente que falhou: a próxima não pode ficar escondida e muda para sempre. Para, sem rearmar A
        // (a falha voltaria a cada aviso). Confirmada: B segue, mas sem ficar presa no empurrão (0,9 ou 1,1).
        if (entry.committed) pair.to.setRate(1)
        else {
          this.cut.add(pair.to.id)
          this.stopQuietly(pair.to)
        }
      }
    }
  }

  /** Canais que contam como tocando (a próxima escondida de uma troca pendente fica de fora). */
  activeCount(): number {
    let n = 0
    for (const ch of this.channels.values()) if (ch.isActive && !this.hidden.has(ch)) n++
    return n
  }

  /** Os canais para o snapshot, sem a próxima escondida de uma troca pendente. */
  infos(): ChannelInfo[] {
    const out: ChannelInfo[] = []
    for (const ch of this.channels.values()) if (!this.hidden.has(ch)) out.push(ch.toInfo())
    return out
  }

  /** Troca de evento: para tudo e desarma. */
  reset(): void {
    this.stopAll()
    this.disposeStandby()
  }

  dispose(): void {
    this.entries.clear()
    for (const ch of this.channels.values()) ch.dispose()
    this.channels.clear()
    this.cut.clear()
    this.hidden.clear()
    this.disposeStandby()
  }

  /** `entryAt`: o ponto de entrada da troca na batida, quando o disparo abre antes dele (no pré-rolo). */
  private createChannel(cue: Cue, startAt?: number, entryAt?: number): CueChannel {
    return new CueChannel({
      ctx: this.opts.ctx,
      output: this.opts.output,
      registry: this.opts.registry,
      cue,
      loopCrossfade: this.opts.loopCrossfade(),
      // Faixa ainda não medida toca sem ajuste (1); o ganho fica fixo até o nivelamento mudar.
      leveling: cue.assetId ? this.opts.registry.levelingGain(cue.assetId) : 1,
      startAt,
      entryAt,
      hooks: this.hooks,
    })
  }

  /**
   * Na batida e corte na batida: a próxima fica aberta e parada; a AlignedEntry a começa muda na hora
   * dela, alinha e a faz subir no ponto da troca, junto com a descida da que sai (que não abaixa agora).
   * Até o compromisso (`commit`) a troca está pendente e a próxima, escondida: a proteção de 400 ms e a
   * transição dela ainda não valem, e o PARAR TUDO, o Abaixar tudo, o disparo manual, a troca de seleção
   * e os comandos na que sai a desfazem (`cancelPending`). Depois dele, o PARAR TUDO e o Abaixar tudo
   * atingem as duas como sempre, e a entrada termina sozinha. Retorna o id do canal da próxima.
   */
  private alignEntry(cue: Cue, follow: FollowStart, plan: FollowPlan): string {
    // Nunca a pré-armada: a próxima abre o que ela toca em `preroll` s (na velocidade do plano) antes do
    // ponto de entrada, sem passar do Trim In.
    const channel = this.createChannel(cue, Math.max(cue.trimIn, plan.startAt - plan.preroll * plan.rate), plan.startAt)
    this.channels.set(channel.id, channel)
    const from = this.channels.get(follow.from)
    if (!from) {
      // Sem a faixa que sai: a próxima entra já, com a troca do plano, e o compromisso é já.
      channel.startHeld()
      channel.enterAt(this.opts.ctx.currentTime, follow.crossfade)
      this.commit(cue, follow.from, channel)
      return channel.id
    }
    this.hidden.add(channel)
    // Pré-carga sem tocar; se falhar, o start() tenta de novo e avisa.
    channel.prepare().catch(() => undefined)
    const entry = new AlignedEntry(from, channel, plan, () => this.commit(cue, follow.from, channel, from))
    this.entries.set(entry, { from: follow.from, to: channel })
    return channel.id
  }

  /**
   * Compromisso da troca alinhada (as rampas agendadas, a próxima soa no ponto): só agora ela vale. A
   * próxima aparece, a proteção de 400 ms dela conta e a transição dela abaixa as outras (menos as duas).
   * Com a que sai (`leaving`) no fundo agora, a próxima entra no mesmo fundo: o envelope dela ainda está em 0.
   */
  private commit(cue: Cue, from: string, channel: CueChannel, leaving?: CueChannel): void {
    this.hidden.delete(channel)
    if (leaving) channel.inheritFundo(leaving)
    this.guard(cue.id)
    // Fora do vigia, como a emenda: o controlador anda a seleção (e arma a seguinte).
    queueMicrotask(() => this.opts.onFollowCommitted(cue.id))
    this.opts.onChange()
    try {
      this.fadeOthers(planTransition(cue).others, from, channel.id)
    } catch (err) {
      // A troca já vale: uma falha ao abaixar as outras não segura a seleção nem o alinhamento de B.
      console.error('[GoStage] transição da entrada alinhada', err)
    }
  }

  /** Desfaz as trocas alinhadas ainda pendentes que `match` escolhe (todas, sem ele); as confirmadas seguem. */
  private cancelPending(match: (pair: AlignedPair) => boolean = () => true): void {
    for (const [entry, pair] of this.entries) {
      if (entry.committed || !match(pair)) continue
      this.entries.delete(entry)
      // A troca desfeita é corte: a próxima escondida nunca conta como fim sozinha.
      this.cut.add(pair.to.id)
      try {
        entry.abort()
      } catch (err) {
        console.error('[GoStage] entrada alinhada', err)
        // O abort parou no meio: a próxima não pode ficar escondida e muda. Para, sem rearmar A.
        this.stopQuietly(pair.to)
      }
    }
  }

  /** A transição da faixa que entra abaixa as outras que tocam (menos as de `except`). */
  private fadeOthers(others: OthersFade, ...except: Array<string | undefined>): void {
    if (others.kind === 'none') return
    for (const ch of this.channels.values()) {
      if (!ch.isActive || except.includes(ch.id)) continue
      this.cut.add(ch.id)
      if (others.kind === 'fixed') ch.fadeOut(others.duration, 'manual', 'equalPower')
      else ch.fadeOut(ch.fadeOutDefault)
    }
  }

  /** Stop que nunca lança (caminhos de erro do vigia e do desfazer). */
  private stopQuietly(ch: CueChannel): void {
    try {
      ch.stop()
    } catch (err) {
      console.error('[GoStage] stop: canal', err)
    }
  }

  /** Um disparo acabou (ou falhou): sai das listas e avisa o fim, fora do vigia como a emenda (a pré-armada não avisa). */
  private forget(ch: CueChannel): void {
    const played = this.channels.delete(ch.id)
    const cut = this.cut.delete(ch.id)
    this.hidden.delete(ch)
    if (this.standby?.channel === ch) this.standby = null
    this.opts.onChange()
    if (played) queueMicrotask(() => this.opts.onChannelEnded?.(ch.cueId, ch.id, cut))
  }

  private disposeStandby(): void {
    const standby = this.standby
    this.standby = null
    standby?.channel.dispose()
  }
}
