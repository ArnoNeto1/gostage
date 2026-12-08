import { expect, vi } from 'vitest'
import { AssetRegistry } from '../../src/audio/AssetRegistry'
import type { CueChannel } from '../../src/audio/CueChannel'
import { CuePlayer, type FollowStart } from '../../src/audio/CuePlayer'
import type { FollowDue } from '../../src/audio/followPlan'
import type { ChannelInfo } from '../../src/audio/types'
import type { Cue } from '../../src/domain/types'
import { audios, FakeNode, trackA, type FakeAudio } from './cuePlayerRig'

// Abaixar sem parar no motor de verdade (CuePlayer → CueChannel → SegmentDeck), com o Web Audio de mentira do
// cuePlayerRig e ganhos que seguem o que foi agendado no relógio do áudio: o `value` de um ganho é o de agora,
// como no Web Audio (o `rampTo` parte dele). Relógio na mão, em passos de 20 ms do vigia: o relógio do áudio,
// os <audio> que tocam e os timers falsos do vitest andam juntos. Ligue os timers falsos no beforeEach.

export const STEP = 0.02

type Point = { kind: 'set' | 'ramp'; value: number; time: number }

/** O relógio que os ganhos leem: o do roteiro de teste mais recente. */
let clock = (): number => 0

/** AudioParam que segue os valores e as rampas lineares agendados, no relógio do áudio. */
export class TimedParam {
  private readonly initial: number
  private points: Point[] = []

  constructor(initial: number) {
    this.initial = initial
  }

  /** O valor de agora (como no Web Audio: o `rampTo` parte dele). */
  get value(): number {
    return this.valueAt(clock())
  }

  /** O valor no instante `time`, pelo que está agendado agora. */
  valueAt(time: number): number {
    let value = this.initial
    let from = Number.NEGATIVE_INFINITY
    for (const point of this.points) {
      if (point.time <= time) {
        value = point.value
        from = point.time
        continue
      }
      if (point.kind === 'ramp' && Number.isFinite(from)) return value + ((point.value - value) * (time - from)) / (point.time - from)
      return value
    }
    return value
  }

  cancelScheduledValues(time: number): void {
    this.points = this.points.filter((point) => point.time < time)
  }

  setValueAtTime(value: number, time: number): void {
    this.add({ kind: 'set', value, time })
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.add({ kind: 'ramp', value, time })
  }

  /** Na mesma hora, o agendado por último vem depois. */
  private add(point: Point): void {
    let i = this.points.length
    while (i > 0 && this.points[i - 1].time > point.time) i--
    this.points.splice(i, 0, point)
  }
}

/** Os ganhos criados, em ordem. Num disparo, o envelope é o primeiro e o do Abaixar, o segundo. */
export const timedGains: TimedGain[] = []

export class TimedGain extends FakeNode {
  readonly gain: TimedParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new TimedParam(options.gain ?? 1)
    timedGains.push(this)
  }
}

/** Sem salto: entre dois passos do vigia (20 ms), o som de uma faixa nunca muda mais que 0,02. */
export function expectSmooth(samples: readonly number[]): void {
  for (let i = 1; i < samples.length; i++) expect(Math.abs(samples[i] - samples[i - 1])).toBeLessThanOrEqual(0.02)
}

const players: CuePlayer[] = []

/** No afterEach: descarta os roteiros criados. */
export function disposeLowerRigs(): void {
  for (const player of players.splice(0)) player.dispose()
}

/** Esvazia as promessas pendentes (abrir o <audio>, play()): nada aqui depende de um timer. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

/** Um disparo do roteiro e o som dele: `level(t)` é o envelope vezes o Abaixar no instante `t` (sem `t`, agora). */
export interface LoweredTrack {
  id: string
  audio: FakeAudio
  /** O envelope (fades da faixa) e o ganho do Abaixar, cada um. */
  envelope: TimedParam
  lowering: TimedParam
  level(time?: number): number
  /** O som da faixa a cada passo do vigia, desde o disparo (ou desde que o teste esvaziou a lista). */
  samples: number[]
  channel(): CueChannel | undefined
  info(): ChannelInfo | undefined
}

/**
 * Um roteiro com `cue` tocando (de 100 s, áudios a1, a2 e a3) desde 10 s no relógio do áudio, já passado o
 * fade-in. `play` dispara outra faixa (ou emenda nela); `run` anda o relógio; `watchAt` leva a primeira à posição
 * e roda o vigia (devolve quantos avisos de emenda vieram). `changes` conta os avisos do motor à interface;
 * `ended`, os fins de disparo (sozinho ou cortado por um comando).
 */
export async function lowerRig(cue: Cue = trackA) {
  vi.stubGlobal('GainNode', TimedGain)
  timedGains.length = 0
  const registry = new AssetRegistry()
  for (const asset of ['a1', 'a2', 'a3']) registry.setBlob(asset, new Blob([new Uint8Array([1])]), 100)
  const ctx = { currentTime: 10, state: 'running', createMediaElementSource: () => new FakeNode() }
  clock = () => ctx.currentTime
  let changes = 0
  const due: Array<{ channelId: string; due: FollowDue }> = []
  const committed: string[] = []
  const ended: Array<{ cueId: string; channelId: string; cut: boolean }> = []
  const player = new CuePlayer({
    ctx: ctx as unknown as AudioContext,
    output: new FakeNode() as unknown as AudioNode,
    registry,
    loopCrossfade: () => 1,
    onChange: () => {
      changes++
    },
    notice: () => undefined,
    onFollowDue: (_cueId, channelId, d) => due.push({ channelId, due: d }),
    onFollowCommitted: (cueId) => committed.push(cueId),
    onChannelEnded: (cueId, channelId, cut) => ended.push({ cueId, channelId, cut }),
  })
  players.push(player)
  const tracks: LoweredTrack[] = []

  /** Dispara `next` (com `follow`, é a emenda: ela entra sozinha, saindo de `follow.from`). */
  const play = async (next: Cue, follow?: FollowStart): Promise<LoweredTrack> => {
    const created = timedGains.length
    const id = player.play(next, follow) ?? ''
    await settle()
    const envelope = timedGains[created].gain
    const lowering = timedGains[created + 1].gain
    const track: LoweredTrack = {
      id,
      audio: audios[audios.length - 1],
      envelope,
      lowering,
      level: (time = ctx.currentTime) => envelope.valueAt(time) * lowering.valueAt(time),
      samples: [],
      channel: () => player.get(id),
      info: () => player.infos().find((ch) => ch.id === id),
    }
    tracks.push(track)
    return track
  }

  const step = async (): Promise<void> => {
    ctx.currentTime += STEP
    for (const audio of audios) audio.advance(STEP)
    player.tick(ctx.currentTime)
    await settle()
    vi.advanceTimersByTime(STEP * 1000)
    await settle()
    for (const track of tracks) track.samples.push(track.level())
  }
  const run = async (seconds: number): Promise<void> => {
    for (let n = Math.round(seconds / STEP); n > 0; n--) await step()
  }

  const first = await play(cue)
  await run(0.1)
  first.samples.length = 0
  const watchAt = async (position: number): Promise<number> => {
    first.audio.currentTime = position
    player.tick(ctx.currentTime)
    await settle()
    return due.length
  }
  return { ...first, player, ctx, due, committed, ended, changes: () => changes, play, run, watchAt }
}
