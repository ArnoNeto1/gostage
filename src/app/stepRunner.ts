import { OneShotTimer } from '../audio/oneShotTimer'
import type { ChannelInfo, ChannelStatus } from '../audio/types'
import { groupMembers, isStep } from '../domain/steps'
import type { Cue, VolumeStep, WaitStep } from '../domain/types'
import type { PendingWaitView } from '../store/stepStore'

// Quem executa as linhas do roteiro no TOCAR: música, Volume e Tocar juntas; e a Esperar, que conta e
// dispara a linha de baixo sozinha. O motor e os stores entram por `StepDeps`; nada de React aqui.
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
  /** A espera pendente mudou (`null` = nenhuma). */
  publish(view: PendingWaitView | null): void
}

/** A espera armada: a vista da tela e o que ela ainda espera. */
interface Wait {
  view: PendingWaitView
  /** Os disparos de cima que ainda soam: o fim cortado de um deles cancela; o fim sozinho tira ele daqui. */
  channels: Set<string>
  /** Até quando um Volume de cima ainda muda o som (ms, `now()`). */
  busyUntil: number
}

/** Disparo vivo para um Volume: carregando, tocando, pausado ou em fade (no fundo e mudo seguem tocando). */
const LIVE: ReadonlySet<ChannelStatus> = new Set(['loading', 'playing', 'paused', 'fading'])
/** Disparo que ainda não acabou (o fim dele ainda vai chegar). */
const NOT_ENDED: ReadonlySet<ChannelStatus> = new Set(['loading', 'playing', 'paused', 'fading', 'stopping'])

const skippedText = (cue: Cue): string => `"${cue.name}" não tem áudio e foi pulada`

export class StepRunner {
  private readonly deps: StepDeps
  /** Um só temporizador: o fim do Volume de cima e, depois, a contagem. */
  private readonly timer = new OneShotTimer()
  private wait: Wait | null = null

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
    const wait = this.wait
    if (!wait?.channels.has(channelId)) return
    if (cut) {
      this.clearWait()
      return
    }
    wait.channels.delete(channelId)
    if (wait.view.phase === 'end') this.checkEnd()
  }

  /** Outra linha selecionada na lista: a espera dela cancela (o próprio alvo, não). A de outra lista segue. */
  selectionChanged(listId: string, id: string | null): void {
    if (this.wait?.view.listId === listId && id !== this.wait.view.targetId) this.clearWait()
  }

  /**
   * O roteiro mudou: se a cadeia de Esperar ou o alvo saíram do lugar, a espera cancela na hora, com
   * aviso. Assim a tela nunca mostra "Toca sozinha" para uma espera que não vai tocar. A lista excluída
   * não tem mais linhas: a espera dela cancela.
   */
  cuesChanged(): void {
    if (!this.wait || this.inPlace(this.wait.view)) return
    this.clearWait()
    this.deps.notice('info', 'A espera foi cancelada: o roteiro mudou')
  }

  /** O Cancelar, Parar tudo, Abaixar e parar tudo, troca de evento: nada toca sozinho. */
  cancel(): void {
    this.clearWait()
  }

  dispose(): void {
    this.clearWait()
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
   * Há uma espera por vez: a nova toma o lugar da de outra lista.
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
    this.deps.select(listId, target?.id ?? null)
    if (waits.length === 0 || !target) return
    this.clearWait()
    // Só os disparos que ainda vão acabar: nenhum = a linha de cima já acabou (ou não tocou).
    const alive = new Set(this.deps.liveChannels().filter((ch) => NOT_ENDED.has(ch.status)).map((ch) => ch.id))
    const fromStart = countNow || waits[0].step.from === 'start'
    this.wait = {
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
    }
    if (fromStart) {
      this.startCount()
      return
    }
    this.checkEnd()
    if (this.wait.view.phase === 'end') this.deps.publish(this.wait.view)
  }

  /** Fase 'end': sem disparo de cima soando e com o Volume de cima terminado, começa a contar. */
  private checkEnd(): void {
    const wait = this.wait
    if (!wait || wait.channels.size > 0) return
    const left = wait.busyUntil - this.deps.now()
    if (left > 0) this.timer.set(left, () => this.checkEnd())
    else this.startCount()
  }

  private startCount(): void {
    const wait = this.wait
    if (!wait) return
    const ms = wait.view.seconds * 1000
    wait.view = { ...wait.view, phase: 'count', fireAt: this.deps.now() + ms }
    this.timer.set(ms, () => this.finish())
    this.deps.publish(wait.view)
  }

  /** Fim da contagem: só toca se a seleção ainda é o alvo e ele ainda está logo abaixo das Esperar. */
  private finish(): void {
    const wait = this.wait
    if (!wait) return
    const ok = this.deps.selectedId(wait.view.listId) === wait.view.targetId && this.inPlace(wait.view)
    this.clearWait()
    if (!ok) return
    // As Esperar só ficam Feitas se a de baixo tocou de fato.
    if (this.deps.autoFire(wait.view.listId)) this.deps.markDone(wait.view.waitIds)
  }

  /** As Esperar da cadeia ainda em sequência no roteiro, com o alvo logo abaixo delas. */
  private inPlace(view: PendingWaitView): boolean {
    const cues = this.deps.cues(view.listId)
    const start = cues.findIndex((c) => c.id === view.waitIds[0])
    if (start < 0) return false
    return [...view.waitIds, view.targetId].every((id, k) => cues[start + k]?.id === id)
  }

  /** Acaba a espera só se ela for da lista. */
  private clearWaitOf(listId: string): void {
    if (this.wait?.view.listId === listId) this.clearWait()
  }

  private clearWait(): void {
    this.timer.clear()
    if (this.wait === null) return
    this.wait = null
    this.deps.publish(null)
  }

  private fireMusic(listId: string, index: number, cue: Cue): boolean {
    if (!cue.assetId) {
      this.deps.notice('warning', skippedText(cue), cue.id)
      this.advanceAfter(listId, index, this.nothing(cue))
      return false
    }
    const channel = this.deps.playMusic(cue, false)
    if (channel === null) return false
    this.advanceAfter(listId, index, { channels: [channel], busyUntil: this.deps.now(), name: cue.name })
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
   * `null` = tentou tocar música, o motor recusou todas e nenhum Volume rodou (nada é marcado Feito).
   */
  private runGroup(listId: string, head: Cue, members: readonly number[]): Fired | null {
    const fired = { channels: [] as string[], busyUntil: this.deps.now(), name: head.name }
    if (members.length === 0) {
      this.deps.notice('warning', 'Tocar juntas sem linhas abaixo: nada tocou', head.id)
      return fired
    }
    let tried = false
    let ranVolume = false
    for (const index of members) {
      const cue = this.deps.cues(listId)[index]
      if (!cue) continue
      if (cue.step?.kind === 'volume') {
        ranVolume = true
        fired.busyUntil = Math.max(fired.busyUntil, this.runVolume(cue, cue.step, fired.channels).busyUntil)
      } else if (isStep(cue)) {
        continue
      } else if (!cue.assetId) {
        this.deps.notice('warning', skippedText(cue), cue.id)
      } else {
        tried = true
        const channel = this.deps.playMusic(cue, fired.channels.length > 0)
        if (channel !== null) fired.channels.push(channel)
      }
    }
    if (tried && fired.channels.length === 0 && !ranVolume) return null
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
    if (!isStep(m) && m.assetId) return m
  }
  return null
}
