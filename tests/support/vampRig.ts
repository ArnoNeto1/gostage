import { expect, vi } from 'vitest'
import { AssetRegistry } from '../../src/audio/AssetRegistry'
import { ALIGN_TOLERANCE, SCHEDULE_LEAD } from '../../src/audio/beatAlign'
import type { CueChannel } from '../../src/audio/CueChannel'
import { CuePlayer } from '../../src/audio/CuePlayer'
import type { FollowDue } from '../../src/audio/followPlan'
import type { ChannelInfo } from '../../src/audio/types'
import { VAMP_CROSSFADE } from '../../src/audio/vampTurn'
import { createCue } from '../../src/domain/defaults'
import type { Cue } from '../../src/domain/types'
import { audios, FakeNode, gains, type FakeAudio, type FakeParam } from './cuePlayerRig'

// Repetir trecho no motor de verdade (CuePlayer → CueChannel → SegmentDeck), com o Web Audio de mentira do
// cuePlayerRig. Relógio na mão: cada passo anda 20 ms no relógio do áudio, nos <audio> que tocam (na
// velocidade de cada um) e nos timers falsos do vitest. Ligue os timers falsos no beforeEach.

export const STEP = 0.02

/** Arquivo de 100 s: a introdução vai de 9 s (o Trim In) a 10 s; o trecho repete de 10 a 14 s. */
export const vampCue = createCue({ id: 'v', name: 'Marcha', assetId: 'm1', trimIn: 9, vamp: true, vampStart: 10, vampEnd: 14 })

/** Uma volta por passagem (o próximo segmento virou o atual), vista no passo do vigia que a agendou. */
export interface Turn {
  now: number
  /** Posição do atual (o que sai) e do próximo (o que entra) nesse passo. */
  from: number
  to: number
  old: FakeAudio
  fresh: FakeAudio
  /** As rampas dos ganhos dos dois segmentos logo depois do passo (as voltas seguintes acrescentam outras). */
  out: Array<{ value: number; time: number }>
  into: Array<{ value: number; time: number }>
}

const players: CuePlayer[] = []

/** No afterEach: descarta os motores criados. */
export function disposeVampRigs(): void {
  for (const player of players.splice(0)) player.dispose()
}

/** O índice, em `gains`, do ganho de cada segmento: o primeiro que o deck cria depois da fonte do <audio>. */
const sources = new Map<FakeAudio, number>()

export const segmentGain = (audio: FakeAudio): FakeParam => gains[sources.get(audio) ?? -1].gain

/** Os <audio> ainda abertos (os fechados saíram do grafo). */
export const live = (): FakeAudio[] => audios.filter((audio) => !audio.closed)

/** Agendada quando a passagem começa daqui a até `SCHEDULE_LEAD` (no relógio): faltando até 75 ms de relógio. */
export const LEAD = SCHEDULE_LEAD + VAMP_CROSSFADE

/**
 * A volta `turn` foi exata: agendada faltando até `LEAD` de relógio (o atual anda a `rate`), com o próximo a
 * até 8 ms do alvo, e a passagem de potência constante (30 ms) toda no futuro, acabando no instante em que o
 * atual chega a `end`.
 */
export function expectExactTurn(turn: Turn, start = 10, end = 14, rate = 1): void {
  expect(turn.from).toBeGreaterThanOrEqual(end - LEAD * rate - 1e-9)
  expect(turn.from).toBeLessThan(end)
  expect(Math.abs(turn.to - (start + turn.from - end))).toBeLessThanOrEqual(ALIGN_TOLERANCE)
  const t0 = turn.now + (end - turn.from) / rate
  expect(t0 - VAMP_CROSSFADE).toBeGreaterThanOrEqual(turn.now)
  expect(turn.out.at(-1)?.value).toBe(0)
  expect(turn.out.at(-1)?.time).toBeCloseTo(t0, 9)
  expect(turn.into.at(-1)?.value).toBe(1)
  expect(turn.into.at(-1)?.time).toBeCloseTo(t0, 9)
  // A curva tem 16 retas: a primeira acaba 1/16 da passagem depois do começo, que é t0 − 30 ms.
  expect(turn.into.at(-16)?.time).toBeCloseTo(t0 - VAMP_CROSSFADE + VAMP_CROSSFADE / 16, 9)
  expect(turn.out.at(-16)?.time).toBeCloseTo(t0 - VAMP_CROSSFADE + VAMP_CROSSFADE / 16, 9)
}

/** Esvazia as promessas pendentes (abrir o <audio>, play()): nada aqui depende de um timer. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

/**
 * Um roteiro tocando `cue` (o canal `id`), já no Trim In. Com `armedAs`, a faixa foi pré-armada nessa versão
 * (antes de ser editada) e o TOCAR usa o canal pré-armado. `changes` conta os avisos do motor à interface.
 */
export async function playingVamp(cue: Cue = vampCue, armedAs?: Cue) {
  sources.clear()
  const registry = new AssetRegistry()
  registry.setBlob('m1', new Blob([new Uint8Array([1])]), 100)
  const ctx = {
    currentTime: 10,
    state: 'running',
    createMediaElementSource: (el: FakeAudio) => {
      sources.set(el, gains.length)
      return new FakeNode()
    },
  }
  let changes = 0
  const due: FollowDue[] = []
  const player = new CuePlayer({
    ctx: ctx as unknown as AudioContext,
    output: new FakeNode() as unknown as AudioNode,
    registry,
    loopCrossfade: () => 1,
    onChange: () => {
      changes++
    },
    notice: () => undefined,
    onFollowDue: (_cueId, _channelId, d) => due.push(d),
    onFollowCommitted: () => undefined,
  })
  players.push(player)
  if (armedAs) {
    player.arm(armedAs)
    await settle()
  }
  const id = player.play(cue) ?? ''
  await settle()

  const channel = (): CueChannel | undefined => player.get(id)
  const position = (): number | null => channel()?.readPosition() ?? null
  const info = (): ChannelInfo | undefined => player.infos().find((ch) => ch.id === id)
  /** O <audio> do segmento atual (o que dá a posição do canal). */
  const current = (): FakeAudio | undefined => {
    const at = position()
    return at === null ? undefined : live().find((audio) => audio.currentTime === at)
  }
  /** O segmento da próxima volta, aberto à parte (fora de uma passagem em andamento). */
  const next = (): FakeAudio | undefined => {
    const now = current()
    return live().find((audio) => audio !== now)
  }

  const turns: Turn[] = []
  const history: Array<{ now: number; position: number | null; vamp: ChannelInfo['vamp'] | undefined }> = []
  const step = async (): Promise<void> => {
    ctx.currentTime += STEP
    for (const audio of audios) audio.advance(STEP)
    const from = position()
    const old = current()
    player.tick(ctx.currentTime)
    const to = position()
    const fresh = current()
    if (from !== null && to !== null && old && fresh && fresh !== old) {
      const out = segmentGain(old).ramps.slice()
      turns.push({ now: ctx.currentTime, from, to, old, fresh, out, into: segmentGain(fresh).ramps.slice() })
    }
    await settle()
    vi.advanceTimersByTime(STEP * 1000)
    await settle()
    history.push({ now: ctx.currentTime, position: position(), vamp: info()?.vamp })
  }
  const run = async (seconds: number): Promise<void> => {
    for (let n = Math.round(seconds / STEP); n > 0; n--) await step()
  }
  const until = async (done: () => boolean, maxSeconds = 30): Promise<void> => {
    for (let n = Math.round(maxSeconds / STEP); n > 0; n--) {
      if (done()) return
      await step()
    }
    throw new Error('o motor não chegou lá')
  }
  const at = (seconds: number): Promise<void> => until(() => (position() ?? 0) >= seconds)
  /** Voltas que saíram por busca (a posição voltou mais de meio segundo sem a passagem): as voltas não exatas. */
  const seekTurns = (): number =>
    history.filter((h, i) => i > 0 && (h.position ?? 0) < (history[i - 1].position ?? 0) - 0.5).length - turns.length

  return { player, id, ctx, due, turns, history, channel, position, info, current, next, step, run, until, at, seekTurns, changes: () => changes }
}
