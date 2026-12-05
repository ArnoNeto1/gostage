import { vi } from 'vitest'
import { AssetRegistry } from '../../src/audio/AssetRegistry'
import { CuePlayer } from '../../src/audio/CuePlayer'
import type { FollowDue, FollowPlan } from '../../src/audio/followPlan'
import { createCue } from '../../src/domain/defaults'
import type { Cue } from '../../src/domain/types'

// Web Audio de mentira (os testes rodam no Node): o bastante para tocar faixas no CuePlayer.

/** Parâmetro que guarda as rampas agendadas (só os pontos `linearRamp`, com o valor e a hora). */
export class FakeParam {
  value: number
  readonly ramps: Array<{ value: number; time: number }> = []
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(): void {}
  setValueAtTime(value: number): void {
    this.value = value
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.ramps.push({ value, time })
  }
}

export class FakeNode {
  connect(): void {}
  disconnect(): void {}
}

/** Todos os ganhos criados, em ordem (o envelope de um disparo é o primeiro que ele cria). */
export const gains: FakeGain[] = []

/** GainNode (e os filtros do equalizador da faixa, que só precisam de `gain`). */
export class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
    gains.push(this)
  }
}

export const audios: FakeAudio[] = []
/**
 * Com `holdPlays()`, o play() só resolve em `releasePlays()` (o play() demorado do <audio>). Como no
 * <audio>, um pause() no meio rejeita o play() pendente (AbortError).
 */
let holding = false
const heldPlays: Array<{ audio: FakeAudio; release: () => void; abort: () => void }> = []
export const holdPlays = (): void => {
  holding = true
}
export const releasePlays = (): void => {
  holding = false
  for (const held of heldPlays.splice(0)) held.release()
}
/** Com `holdSeeks()`, a busca muda a posição mas o `seeked` só vem em `releaseSeeks()`. */
let holdingSeeks = false
const heldSeeks: FakeAudio[] = []
export const holdSeeks = (): void => {
  holdingSeeks = true
}
export const releaseSeeks = (): void => {
  holdingSeeks = false
  for (const audio of heldSeeks.splice(0)) audio.dispatchEvent(new Event('seeked'))
}
/** Atraso (s) do play() até a posição começar a andar: no Chromium, 12–19 ms. Zera no installFakeAudio. */
let playLatency = 0
export const setPlayLatency = (seconds: number): void => {
  playLatency = seconds
}

/** <audio> de mentira, de 100 s: pronto na hora, e a busca termina na hora (`seeked`). */
export class FakeAudio extends EventTarget {
  preload = ''
  src = ''
  readyState = 4
  paused = true
  duration = 100
  error = null
  playbackRate = 1
  /** Fechado pelo deck (sem `src`): saiu do grafo. */
  closed = false
  private time = 0
  /** O que falta do atraso do play() (s). */
  private lag = 0
  /** Fim forçado pelo teste (`ended = true`), que vale até depois de uma busca. */
  private forcedEnd = false
  constructor() {
    super()
    audios.push(this)
  }
  /** Como no <audio>: no fim do arquivo (ou forçado pelo teste). Uma busca para antes do fim o desfaz. */
  get ended(): boolean {
    return this.forcedEnd || this.time >= this.duration
  }
  set ended(value: boolean) {
    this.forcedEnd = value
  }
  get currentTime(): number {
    return this.time
  }
  set currentTime(value: number) {
    this.time = value
    if (holdingSeeks) heldSeeks.push(this)
    else this.dispatchEvent(new Event('seeked'))
  }
  play(): Promise<void> {
    if (this.paused) this.lag = playLatency
    if (holding) {
      return new Promise((resolve, reject) => {
        heldPlays.push({
          audio: this,
          release: () => {
            this.paused = false
            resolve()
          },
          abort: () => reject(new DOMException('play() interrompido por pause()', 'AbortError')),
        })
      })
    }
    this.paused = false
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
    for (let i = heldPlays.length - 1; i >= 0; i--) if (heldPlays[i].audio === this) heldPlays.splice(i, 1)[0].abort()
  }
  /**
   * O relógio andou `seconds`: tocando, a posição anda na velocidade dele (sem busca), depois do atraso do
   * play(), e para no fim, como o <audio>.
   */
  advance(seconds: number): void {
    if (this.paused) return
    const lagged = Math.min(this.lag, seconds)
    this.lag -= lagged
    this.time = Math.min(this.duration, this.time + (seconds - lagged) * this.playbackRate)
    if (this.time >= this.duration) this.paused = true
  }
  load(): void {}
  removeAttribute(): void {
    this.closed = true
  }
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const players: CuePlayer[] = []

/** No beforeEach: os de mentira no lugar do Web Audio, com as listas zeradas. */
export function installFakeAudio(): void {
  audios.length = 0
  gains.length = 0
  holding = false
  heldPlays.length = 0
  holdingSeeks = false
  heldSeeks.length = 0
  playLatency = 0
  vi.stubGlobal('GainNode', FakeGain)
  vi.stubGlobal('BiquadFilterNode', FakeGain)
  vi.stubGlobal('Audio', FakeAudio)
}

/** No afterEach: descarta os motores criados e devolve o Web Audio. */
export function removeFakeAudio(): void {
  for (const player of players.splice(0)) player.dispose()
  vi.unstubAllGlobals()
}

/** A que sai: 100 s, emenda faltando 6 s (o ponto de hoje é 94 s). */
export const trackA = createCue({ id: 'a', name: 'A', assetId: 'a1', autoFollow: true, autoFollowSeconds: 6 })
export const trackB = createCue({ id: 'b', name: 'B', assetId: 'a2' })
/** Uma terceira faixa, que entra por cima das outras (sem transição). */
export const trackC = createCue({ id: 'c', name: 'C', assetId: 'a3' })

/**
 * Um roteiro com A já tocando (`fadeA` é o envelope dela). `watchAt` leva A à posição, roda o vigia
 * no relógio de agora (`ctx.currentTime`) e diz quantos avisos de emenda vieram. `committed` guarda as
 * trocas alinhadas confirmadas; `notices`, os avisos do motor.
 */
export async function playingA() {
  const due: Array<{ cueId: string; channelId: string; due: FollowDue }> = []
  const committed: string[] = []
  const notices: string[] = []
  const registry = new AssetRegistry()
  registry.setBlob('a1', new Blob([new Uint8Array([1])]), 100)
  registry.setBlob('a2', new Blob([new Uint8Array([2])]), 100)
  registry.setBlob('a3', new Blob([new Uint8Array([3])]), 100)
  const ctx = { currentTime: 10, state: 'running', createMediaElementSource: () => new FakeNode() }
  const player = new CuePlayer({
    ctx: ctx as unknown as AudioContext,
    output: new FakeNode() as unknown as AudioNode,
    registry,
    loopCrossfade: () => 1,
    onChange: () => undefined,
    notice: (_level, message) => notices.push(message),
    onFollowDue: (cueId, channelId, d) => due.push({ cueId, channelId, due: d }),
    onFollowCommitted: (cueId) => committed.push(cueId),
  })
  players.push(player)
  const fadeA = gains.length
  const id = player.play(trackA) ?? ''
  await flush()
  const audioA = audios[audios.length - 1]
  const watchAt = async (position: number): Promise<number> => {
    audioA.currentTime = position
    player.tick(ctx.currentTime)
    await flush()
    return due.length
  }
  return { player, id, due, committed, notices, watchAt, ctx, audioA, fadeA: gains[fadeA].gain }
}

/** Sai de A em 80 s, com troca de 3 s; B entra em 6 s (abre em 4 s, 2 s antes, e começa quando A passa de 77,97 s). */
export const beat: FollowPlan = { kind: 'beat', exitAt: 80, crossfade: 3, startAt: 6, preroll: 2, rate: 1, nextCueId: 'b' }

/** Emenda em B na batida; devolve o canal de B e o envelope dele (o primeiro ganho que o disparo cria). */
export function followBeat(player: CuePlayer, from: string, b: Cue = trackB, followPlan: FollowPlan = beat) {
  const created = gains.length
  const idB = player.play(b, { from, crossfade: 3, plan: followPlan }) ?? ''
  return { idB, fadeB: gains[created].gain, audioB: audios[audios.length - 1] }
}
