import { mediaKeyOf, skippedMediaText, type RowMedia } from '../audio/mediaSource'
import { OneShotTimer } from '../audio/oneShotTimer'
import type { ChannelInfo, ChannelStatus } from '../audio/types'
import { groupMembers, isStep } from '../domain/steps'
import type { Cue, PhotoStep, SlideshowStep, VolumeStep, WaitStep } from '../domain/types'
import type { ScreenEntry } from '../projector/screenStack'
import type { PendingWaitView } from '../store/stepStore'

// Quem executa as linhas do roteiro no TOCAR: música, Volume, Tocar juntas, Foto e Sequência; e a Esperar,
// que conta e dispara a linha de baixo sozinha. O motor e os stores entram por `StepDeps`; nada de React aqui.
// Tudo que é posicional (a linha de baixo, a cadeia de Esperar, o Tocar juntas) conta só as linhas da
// própria lista (`listId`); cada lista tem a sua seleção.

/** O que um disparo deixou soando: os canais e até quando um Volume ainda muda o som. */
export interface Fired {
  channels: readonly string[]
  /** Em ms, no relógio de `now()`. */
  busyUntil: number
  name: string
}

export interface StepDeps {
  /** As linhas da lista, na ordem do roteiro (lista que não existe mais: nenhuma). */
  cues(listId: string): readonly Cue[]
  /** Uma linha de qualquer lista (o alvo de um Volume não depende de posição). */
  findCue(id: string): Cue | undefined
  /** A próxima da lista. */
  selectedId(listId: string): string | null
  /** O `selectCue` do controlador (pré-arma só a da aba aberta). */
  select(listId: string, id: string | null): void
  /** Passa por `effective()`; `overlap` = entra por cima, sem a transição da faixa. */
  playMusic(cue: Cue, overlap: boolean): string | null
  liveChannels(): readonly ChannelInfo[]
  levelChannel(channelId: string, level: number, seconds: number, stopAtZero: boolean): void
  notice(level: 'warning' | 'info', message: string, refId?: string): void
  markDone(ids: readonly string[]): void
  /** ms, performance.now */
  now(): number
  /** O TOCAR automático no fim da Esperar da lista (com a trava; nunca o `go()`). `false` = a de baixo não tocou. */
  autoFire(listId: string): boolean
  /** A espera pendente da lista mudou (`null` = nenhuma). */
  publish(listId: string, view: PendingWaitView | null): void
  /** O nome da lista para os avisos, só com mais de uma lista no evento. */
  listLabel?(listId: string): string | undefined
  /** "Recomeçar do início" da lista: a linha que vira a próxima depois da última (`null` = a lista fica no fim). */
  restartId?(listId: string): string | null
  /** Põe no telão, por cima do que está (linha Foto ou Sequência). Não mexe no som. */
  showOnScreen(entry: ScreenEntry): void
  /**
   * O arquivo da linha (`rowMedia` com o motor): vídeo que não está neste computador é pulado como música
   * sem áudio. Ausente = só olha se a linha tem arquivo.
   */
  media?(cue: Cue): RowMedia
}

/** A espera armada de uma lista: a vista da tela e o que ela ainda espera. */
interface Wait {
  view: PendingWaitView
  /** Os disparos de cima que ainda soam: o fim cortado de um deles cancela; o fim sozinho tira ele daqui. */
  channels: Set<string>
  /** Até quando um Volume de cima ainda muda o som (ms, `now()`). */
  busyUntil: number
  /** O temporizador da espera: o fim do Volume de cima e, depois, a contagem. */
  timer: OneShotTimer
}

/** Disparo vivo para um Volume: carregando, tocando, pausado ou em fade (no fundo e mudo seguem tocando). */
const LIVE: ReadonlySet<ChannelStatus> = new Set(['loading', 'playing', 'paused', 'fading'])
/** Disparo que ainda não acabou (o fim dele ainda vai chegar). */
const NOT_ENDED: ReadonlySet<ChannelStatus> = new Set(['loading', 'playing', 'paused', 'fading', 'stopping'])

const noPhotoText = (cue: Cue): string => `"${cue.name}" não tem foto e foi pulada`
const noPhotosText = (cue: Cue): string => `"${cue.name}" não tem fotos e foi pulada`
const CHANGED_TEXT = 'A espera foi cancelada: o roteiro mudou'
/** O corte da faixa de cima pode vir de outra aba (a transição de um TOCAR de outra lista): diz qual espera foi. */
const cutText = (list: string | undefined): string =>
  `A espera${list === undefined ? '' : ` de «${list}»`} foi cancelada: a música de cima foi parada`

export class StepRunner {
  private readonly deps: StepDeps
  /** Uma espera por lista: a de uma lista nunca cancela a de outra. */
  private readonly waits = new Map<string, Wait>()

  constructor(deps: StepDeps) {
    this.deps = deps
  }

  /** TOCAR na linha `index` da lista: executa e anda a seleção dela. `false` = nada tocou. */
  fireLine(listId: string, index: number): boolean {
    // TOCAR adianta: a espera pendente da lista acaba antes de qualquer coisa (a de outra lista segue).
    this.clearWaitOf(listId)
    const cues = this.deps.cues(listId)
    const cue = cues[index]
    if (!cue) return false
    switch (cue.step?.kind) {
      case 'volume': {
        this.advanceAfter(listId, index, this.runVolume(cue, cue.step))
        return true
      }
      case 'group': {
        const members = groupMembers(cues, index)
        const fired = this.runGroup(listId, cue, members)
        // O motor recusou todas as músicas (e nenhum Volume rodou): como a música recusada, não anda.
        if (fired === null) return false
        // Sem linhas, anda uma linha só; com elas, vai para a de depois do grupo.
        this.advanceAfter(listId, members.length > 0 ? members[members.length - 1] : index, fired)
        return members.length > 0
      }
      case 'wait': {
        // TOCAR na própria Esperar: conta já e toca a de baixo no fim.
        const above = cues[index - 1]
        this.arm(listId, index, { channels: [], busyUntil: 0, name: above?.name ?? cue.name }, true)
        return false
      }
      case 'photo':
      case 'slideshow': {
        // Telão: mostra e desce, sem parar música. A foto não tem fim: a Esperar de baixo conta já.
        const shown = this.runScreen(cue, cue.step)
        this.advanceAfter(listId, index, this.nothing(cue))
        return shown
      }
      default:
        return this.fireMusic(listId, index, cue)
    }
  }

  /**
   * A linha `index` já foi disparada na sequência (TOCAR, emenda ou espera): a seleção vai para a de
   * baixo. Se ela for uma Esperar (ou várias seguidas), a seleção pula a cadeia e a espera fica armada.
   */
  advanceAfter(listId: string, index: number, fired: Fired): void {
    this.clearWaitOf(listId)
    this.arm(listId, index + 1, fired, false)
  }

  /** O motor avisou o fim de um disparo. Cortado por um comando: cancela; sozinho: sai da espera. */
  channelEnded(channelId: string, cut: boolean): void {
    for (const wait of this.waits.values()) {
      if (!wait.channels.has(channelId)) continue
      if (cut) {
        this.clearWaitOf(wait.view.listId)
        this.deps.notice('info', cutText(this.deps.listLabel?.(wait.view.listId)))
        continue
      }
      wait.channels.delete(channelId)
      if (wait.view.phase === 'end') this.checkEnd(wait)
    }
  }

  /**
   * Outra linha selecionada na lista: a espera dela cancela (o próprio alvo, não). A de outra lista segue.
   * Se a espera já saiu do lugar (lista excluída, roteiro mudou), cancela com aviso, venha isto antes ou
   * depois do `cuesChanged`.
   */
  selectionChanged(listId: string, id: string | null): void {
    const wait = this.waits.get(listId)
    if (!wait || id === wait.view.targetId) return
    const moved = !this.inPlace(wait.view)
    this.clearWaitOf(listId)
    if (moved) this.deps.notice('info', CHANGED_TEXT)
  }

  /**
   * O roteiro mudou: se a cadeia de Esperar ou o alvo saíram do lugar, a espera cancela na hora, com
   * aviso. Assim a tela nunca mostra "Toca sozinha" para uma espera que não vai tocar. A lista excluída
   * não tem mais linhas: a espera dela cancela.
   */
  cuesChanged(): void {
    for (const wait of this.waits.values()) {
      if (this.inPlace(wait.view)) continue
      this.clearWaitOf(wait.view.listId)
      this.deps.notice('info', CHANGED_TEXT)
    }
  }

  /** O Cancelar (só a espera da lista), Parar tudo, Abaixar e parar tudo, troca de evento (todas): nada toca sozinho. */
  cancel(listId?: string): void {
    if (listId !== undefined) this.clearWaitOf(listId)
    else for (const id of this.waits.keys()) this.clearWaitOf(id)
  }

  dispose(): void {
    this.cancel()
  }

  /** ▶ de um Volume ou de um Tocar juntas: executa sem mexer na seleção. */
  runNow(listId: string, cueId: string): void {
    const cues = this.deps.cues(listId)
    const index = cues.findIndex((c) => c.id === cueId)
    const cue = cues[index]
    if (cue?.step?.kind === 'volume') this.runVolume(cue, cue.step)
    else if (cue?.step?.kind === 'group') this.runGroup(listId, cue, groupMembers(cues, index))
  }

  /**
   * Arma a cadeia de Esperar que começa em `start`; o alvo é a linha depois dela. Primeiro seleciona o
   * alvo e só depois cria a espera: assim a troca de seleção não cancela a espera nova.
   * `countNow` = conta já (TOCAR na própria Esperar); senão vale o "contar a partir de" da primeira.
   */
  private arm(listId: string, start: number, fired: Fired, countNow: boolean): void {
    const cues = this.deps.cues(listId)
    const waits: Array<{ id: string; step: WaitStep }> = []
    for (let i = start; cues[i]?.step?.kind === 'wait'; i++) {
      waits.push({ id: cues[i].id, step: cues[i].step as WaitStep })
    }
    const target = cues[start + waits.length]
    // TOCAR na própria Esperar da última linha: não faz nada (a seleção fica onde está).
    if (countNow && !target) return
    // A última linha tocou: com "Recomeçar do início", a próxima volta ao começo da lista (não "Fim do roteiro").
    const restart = start >= cues.length ? (this.deps.restartId?.(listId) ?? null) : null
    this.deps.select(listId, target?.id ?? restart)
    if (waits.length === 0 || !target) return
    this.clearWaitOf(listId)
    // Só os disparos que ainda vão acabar: nenhum = a linha de cima já acabou (ou não tocou).
    const alive = new Set(this.deps.liveChannels().filter((ch) => NOT_ENDED.has(ch.status)).map((ch) => ch.id))
    const fromStart = countNow || waits[0].step.from === 'start'
    const wait: Wait = {
      view: {
        listId,
        waitIds: waits.map((w) => w.id),
        targetId: target.id,
        phase: 'end',
        fireAt: null,
        seconds: waits.reduce((sum, w) => sum + w.step.seconds, 0),
        aboveName: fired.name,
      },
      channels: new Set(fired.channels.filter((id) => alive.has(id))),
      busyUntil: fromStart ? 0 : fired.busyUntil,
      timer: new OneShotTimer(),
    }
    this.waits.set(listId, wait)
    if (fromStart) {
      this.startCount(wait)
      return
    }
    this.checkEnd(wait)
    if (wait.view.phase === 'end') this.deps.publish(listId, wait.view)
  }

  /** A espera ainda é a armada da lista dela (não foi cancelada nem trocada). */
  private isArmed(wait: Wait): boolean {
    return this.waits.get(wait.view.listId) === wait
  }

  /** Fase 'end': sem disparo de cima soando e com o Volume de cima terminado, começa a contar. */
  private checkEnd(wait: Wait): void {
    if (!this.isArmed(wait) || wait.channels.size > 0) return
    const left = wait.busyUntil - this.deps.now()
    if (left > 0) wait.timer.set(left, () => this.checkEnd(wait))
    else this.startCount(wait)
  }

  private startCount(wait: Wait): void {
    if (!this.isArmed(wait)) return
    const ms = wait.view.seconds * 1000
    wait.view = { ...wait.view, phase: 'count', fireAt: this.deps.now() + ms }
    wait.timer.set(ms, () => this.finish(wait))
    this.deps.publish(wait.view.listId, wait.view)
  }

  /** Fim da contagem: só toca se a seleção ainda é o alvo e ele ainda está logo abaixo das Esperar. */
  private finish(wait: Wait): void {
    if (!this.isArmed(wait)) return
    const { listId } = wait.view
    const ok = this.deps.selectedId(listId) === wait.view.targetId && this.inPlace(wait.view)
    this.clearWaitOf(listId)
    if (!ok) return
    // As Esperar só ficam Feitas se a de baixo tocou de fato.
    if (this.deps.autoFire(listId)) this.deps.markDone(wait.view.waitIds)
  }

  /** As Esperar da cadeia ainda em sequência no roteiro, com o alvo logo abaixo delas. */
  private inPlace(view: PendingWaitView): boolean {
    const cues = this.deps.cues(view.listId)
    const start = cues.findIndex((c) => c.id === view.waitIds[0])
    if (start < 0) return false
    return [...view.waitIds, view.targetId].every((id, k) => cues[start + k]?.id === id)
  }

  /** Acaba a espera da lista (se houver). */
  private clearWaitOf(listId: string): void {
    const wait = this.waits.get(listId)
    if (!wait) return
    wait.timer.clear()
    this.waits.delete(listId)
    this.deps.publish(listId, null)
  }

  /** O arquivo da linha: `ready` toca; `none` e `missingVideo` são pulados com aviso. */
  private mediaOf(cue: Cue): RowMedia {
    return this.deps.media?.(cue) ?? (mediaKeyOf(cue) ? 'ready' : 'none')
  }

  private fireMusic(listId: string, index: number, cue: Cue): boolean {
    const media = this.mediaOf(cue)
    if (media !== 'ready') {
      this.deps.notice('warning', skippedMediaText(cue, media), cue.id)
      this.advanceAfter(listId, index, this.nothing(cue))
      return false
    }
    const channel = this.deps.playMusic(cue, false)
    if (channel === null) return false
    this.advanceAfter(listId, index, { channels: [channel], busyUntil: this.deps.now(), name: cue.name })
    return true
  }

  /** Foto ou Sequência: põe no telão e fica Feita. Sem foto: aviso e nada no telão (`false`). */
  private runScreen(cue: Cue, step: PhotoStep | SlideshowStep): boolean {
    if (step.kind === 'photo') {
      if (!step.assetId) {
        this.deps.notice('warning', noPhotoText(cue), cue.id)
        return false
      }
      this.deps.showOnScreen({ kind: 'photo', id: cue.id, assetId: step.assetId })
    } else {
      if (step.assetIds.length === 0) {
        this.deps.notice('warning', noPhotosText(cue), cue.id)
        return false
      }
      const { assetIds, seconds } = step
      this.deps.showOnScreen({ kind: 'slideshow', id: cue.id, assetIds: [...assetIds], seconds, startedAt: this.deps.now() })
    }
    this.deps.markDone([cue.id])
    return true
  }

  private nothing(cue: Cue): Fired {
    return { channels: [], busyUntil: this.deps.now(), name: cue.name }
  }

  /**
   * Volume: muda os disparos vivos do alvo (ou todos) e fica ocupado pelo tempo do passo.
   * `own` = os disparos do próprio Tocar juntas: o grupo é um instante só, então o Volume "todas" não
   * pega eles (o Volume numa música do grupo, sim).
   */
  private runVolume(cue: Cue, step: VolumeStep, own: readonly string[] = []): Fired {
    const fired: Fired = { channels: [], busyUntil: this.deps.now() + step.seconds * 1000, name: cue.name }
    const target = step.target === null ? null : this.deps.findCue(step.target)
    if (target !== null && (!target || isStep(target))) {
      // Não fez nada: avisa e não fica Feito.
      this.deps.notice('warning', 'O passo Volume não tem música: ela foi apagada do roteiro', cue.id)
      return fired
    }
    this.deps.markDone([cue.id])
    let live = this.deps.liveChannels().filter((ch) => LIVE.has(ch.status))
    if (target === null) {
      live = live.filter((ch) => !own.includes(ch.id))
    } else {
      live = live.filter((ch) => ch.cueId === target.id)
      if (live.length === 0) {
        this.deps.notice('info', `"${target.name}" não está tocando`, cue.id)
        return fired
      }
    }
    for (const ch of live) this.deps.levelChannel(ch.id, step.level, step.seconds, step.stopAtZero)
    return fired
  }

  /**
   * Tocar juntas: as linhas do grupo de cima para baixo. A primeira música com áudio usa a transição
   * dela; as outras entram por cima, senão uma "Abaixar as anteriores" derrubaria o próprio grupo.
   * Se a primeira for recusada pelo motor, a seguinte que tocar é quem usa a transição dela.
   * Foto e Sequência do grupo entram no telão junto. `null` = tentou tocar música, o motor recusou todas e
   * nenhum Volume rodou nem foto entrou (nada é marcado Feito).
   */
  private runGroup(listId: string, head: Cue, members: readonly number[]): Fired | null {
    const fired = { channels: [] as string[], busyUntil: this.deps.now(), name: head.name }
    if (members.length === 0) {
      this.deps.notice('warning', 'Tocar juntas sem linhas abaixo: nada tocou', head.id)
      return fired
    }
    let tried = false
    // Um Volume rodou ou uma foto entrou no telão: o grupo fez algo mesmo com as músicas recusadas.
    let ranStep = false
    for (const index of members) {
      const cue = this.deps.cues(listId)[index]
      if (!cue) continue
      if (cue.step?.kind === 'volume') {
        ranStep = true
        fired.busyUntil = Math.max(fired.busyUntil, this.runVolume(cue, cue.step, fired.channels).busyUntil)
      } else if (cue.step?.kind === 'photo' || cue.step?.kind === 'slideshow') {
        // A foto entra junto das músicas, na ordem das linhas (a de baixo fica por cima no telão).
        if (this.runScreen(cue, cue.step)) ranStep = true
      } else if (isStep(cue)) {
        continue
      } else if (this.mediaOf(cue) !== 'ready') {
        const media = this.mediaOf(cue)
        this.deps.notice('warning', skippedMediaText(cue, media), cue.id)
      } else {
        tried = true
        const channel = this.deps.playMusic(cue, fired.channels.length > 0)
        if (channel !== null) fired.channels.push(channel)
      }
    }
    if (tried && fired.channels.length === 0 && !ranStep) return null
    this.deps.markDone([head.id])
    return fired
  }
}

/** A música que o TOCAR vai tocar primeiro na linha `index` (para pré-armar); `null` = nenhuma. */
export function firstMusicOf(cues: readonly Cue[], index: number): Cue | null {
  const cue = cues[index]
  if (!cue) return null
  if (!isStep(cue)) return cue
  if (cue.step.kind !== 'group') return null
  for (const member of groupMembers(cues, index)) {
    const m = cues[member]
    if (!isStep(m) && mediaKeyOf(m)) return m
  }
  return null
}
