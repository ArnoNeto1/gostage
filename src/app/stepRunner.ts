import type { ChannelInfo, ChannelStatus } from '../audio/types'
import { groupMembers, isStep } from '../domain/steps'
import type { Cue, VolumeStep } from '../domain/types'

// Quem executa as linhas do roteiro no TOCAR: música, Volume e Tocar juntas (a Esperar, por ora, só
// passa a seleção adiante). O motor e os stores entram por `StepDeps`; nada de React aqui.

/** O que um disparo deixou soando: os canais e até quando um Volume ainda muda o som. */
export interface Fired {
  channels: readonly string[]
  /** Em ms, no relógio de `now()`. */
  busyUntil: number
  name: string
}

export interface StepDeps {
  cues(): readonly Cue[]
  selectedId(): string | null
  /** O `selectCue` do controlador (pré-arma). */
  select(id: string | null): void
  /** Passa por `effective()`; `overlap` = entra por cima, sem a transição da faixa. */
  playMusic(cue: Cue, overlap: boolean): string | null
  liveChannels(): readonly ChannelInfo[]
  levelChannel(channelId: string, level: number, seconds: number, stopAtZero: boolean): void
  notice(level: 'warning' | 'info', message: string, refId?: string): void
  markDone(ids: readonly string[]): void
  /** ms, performance.now */
  now(): number
}

/** Disparo vivo para um Volume: carregando, tocando, pausado ou em fade (no fundo e mudo seguem tocando). */
const LIVE: ReadonlySet<ChannelStatus> = new Set(['loading', 'playing', 'paused', 'fading'])

const skippedText = (cue: Cue): string => `"${cue.name}" não tem áudio e foi pulada`

export class StepRunner {
  private readonly deps: StepDeps

  constructor(deps: StepDeps) {
    this.deps = deps
  }

  /** TOCAR na linha `index`: executa e anda a seleção. `false` = nada tocou. */
  fireLine(index: number): boolean {
    const cue = this.deps.cues()[index]
    if (!cue) return false
    switch (cue.step?.kind) {
      case 'volume': {
        this.advanceAfter(index, this.runVolume(cue, cue.step))
        return true
      }
      case 'group': {
        const members = groupMembers(this.deps.cues(), index)
        const fired = this.runGroup(cue, members)
        // O motor recusou todas as músicas (e nenhum Volume rodou): como a música recusada, não anda.
        if (fired === null) return false
        // Sem linhas, anda uma linha só; com elas, vai para a de depois do grupo.
        this.advanceAfter(members.length > 0 ? members[members.length - 1] : index, fired)
        return members.length > 0
      }
      case 'wait':
        // A espera em si vem depois: por ora o TOCAR numa Esperar só passa a seleção adiante.
        this.deps.select(this.idAt(index + 1))
        return false
      default:
        return this.fireMusic(index, cue)
    }
  }

  /** A linha `index` já foi disparada na sequência (a emenda): a seleção vai para a de baixo. */
  advanceAfter(index: number, _fired: Fired): void {
    this.deps.select(this.idAt(index + 1))
  }

  /** ▶ de um Volume ou de um Tocar juntas: executa sem mexer na seleção. */
  runNow(cueId: string): void {
    const cues = this.deps.cues()
    const index = cues.findIndex((c) => c.id === cueId)
    const cue = cues[index]
    if (cue?.step?.kind === 'volume') this.runVolume(cue, cue.step)
    else if (cue?.step?.kind === 'group') this.runGroup(cue, groupMembers(cues, index))
  }

  private idAt(index: number): string | null {
    return this.deps.cues()[index]?.id ?? null
  }

  private fireMusic(index: number, cue: Cue): boolean {
    if (!cue.assetId) {
      this.deps.notice('warning', skippedText(cue), cue.id)
      this.advanceAfter(index, this.nothing(cue))
      return false
    }
    const channel = this.deps.playMusic(cue, false)
    if (channel === null) return false
    this.advanceAfter(index, { channels: [channel], busyUntil: this.deps.now(), name: cue.name })
    return true
  }

  private nothing(cue: Cue): Fired {
    return { channels: [], busyUntil: this.deps.now(), name: cue.name }
  }

  /** Volume: muda os disparos vivos do alvo (ou todos) e fica ocupado pelo tempo do passo. */
  private runVolume(cue: Cue, step: VolumeStep): Fired {
    const fired: Fired = { channels: [], busyUntil: this.deps.now() + step.seconds * 1000, name: cue.name }
    this.deps.markDone([cue.id])
    let live = this.deps.liveChannels().filter((ch) => LIVE.has(ch.status))
    if (step.target !== null) {
      const target = this.deps.cues().find((c) => c.id === step.target)
      if (!target || isStep(target)) {
        this.deps.notice('warning', 'O passo Volume não tem música: ela foi apagada do roteiro', cue.id)
        return fired
      }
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
  private runGroup(head: Cue, members: readonly number[]): Fired | null {
    const fired = { channels: [] as string[], busyUntil: this.deps.now(), name: head.name }
    if (members.length === 0) {
      this.deps.notice('warning', 'Tocar juntas sem linhas abaixo: nada tocou', head.id)
      return fired
    }
    let tried = false
    let ranVolume = false
    for (const index of members) {
      const cue = this.deps.cues()[index]
      if (!cue) continue
      if (cue.step?.kind === 'volume') {
        ranVolume = true
        fired.busyUntil = Math.max(fired.busyUntil, this.runVolume(cue, cue.step).busyUntil)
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
