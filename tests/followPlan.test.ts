import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'
import { CuePlayer } from '../src/audio/CuePlayer'
import { followDue, type FollowDue, type FollowPlan } from '../src/audio/followPlan'
import { createCue } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'

/** Troca na frase: sai de A em 40 s, troca de 3 s, B parte de 2 s. */
const PHRASE: FollowPlan = { kind: 'phrase', exitAt: 40, crossfade: 3, startAt: 2, preroll: 0, nextCueId: 'b' }

/** O vigia numa faixa de 60 s (região inteira) que emenda faltando 6 s, na posição dada. */
const dueAt = (position: number, plan: FollowPlan | null = null): FollowDue | null =>
  followDue({ followSeconds: 6, plan, position, regionLength: 60, remaining: 60 - position })

describe('followDue sem plano: a emenda de hoje', () => {
  it('a próxima entra quando falta o tempo pedido; a troca dura o que ainda falta', () => {
    expect(dueAt(50)).toBeNull()
    expect(dueAt(54)).toEqual({ crossfade: 6, plan: null })
    expect(dueAt(57.5)).toEqual({ crossfade: 2.5, plan: null })
  })

  it('limitada à metade da faixa; desligada ou fim desconhecido não emenda', () => {
    expect(followDue({ followSeconds: 6, plan: null, position: 3, regionLength: 8, remaining: 5 })).toBeNull()
    expect(followDue({ followSeconds: 6, plan: null, position: 4, regionLength: 8, remaining: 4 })).toEqual({
      crossfade: 4,
      plan: null,
    })
    expect(followDue({ followSeconds: 0, plan: null, position: 59, regionLength: 60, remaining: 1 })).toBeNull()
    const unknownEnd = Number.POSITIVE_INFINITY
    expect(followDue({ followSeconds: 6, plan: null, position: 59, regionLength: unknownEnd, remaining: unknownEnd })).toBeNull()
  })

  it('piso de 20 ms: com o vigia chegando no fim (ou depois), a troca nunca dura zero', () => {
    expect(dueAt(59.995)).toEqual({ crossfade: 0.02, plan: null })
    expect(dueAt(60)).toEqual({ crossfade: 0.02, plan: null })
    expect(dueAt(60.1)).toEqual({ crossfade: 0.02, plan: null })
  })
})

describe('followDue com plano (troca na frase)', () => {
  it('antes do ponto do plano não emenda', () => {
    expect(dueAt(39.98, PHRASE)).toBeNull()
  })

  it('no ponto e até 0,25 s depois: a troca do plano', () => {
    expect(dueAt(40, PHRASE)).toEqual({ crossfade: 3, plan: PHRASE })
    expect(dueAt(40.2, PHRASE)).toEqual({ crossfade: 3, plan: PHRASE })
    expect(dueAt(40.25, PHRASE)).toEqual({ crossfade: 3, plan: PHRASE })
  })

  it('o operador pulou para além do ponto: vale a emenda de hoje, sem plano', () => {
    expect(dueAt(41, PHRASE)).toBeNull() // ainda faltam 19 s
    expect(dueAt(55, PHRASE)).toEqual({ crossfade: 5, plan: null })
  })

  it('por enquanto, "na batida" e "corte na batida" também saem no ponto, sem pré-rolo', () => {
    const beat: FollowPlan = { ...PHRASE, kind: 'beat', preroll: 2 }
    const cut: FollowPlan = { ...PHRASE, kind: 'cut', preroll: 2 }
    expect(dueAt(38, beat)).toBeNull()
    expect(dueAt(40, beat)).toEqual({ crossfade: 3, plan: beat })
    expect(dueAt(38, cut)).toBeNull()
    expect(dueAt(40, cut)).toEqual({ crossfade: 3, plan: cut })
  })
})

// Web Audio de mentira (os testes rodam no Node): o bastante para tocar faixas no CuePlayer.

class FakeParam {
  value: number
  constructor(value: number) {
    this.value = value
  }
  cancelScheduledValues(): void {}
  setValueAtTime(value: number): void {
    this.value = value
  }
  linearRampToValueAtTime(): void {}
}

class FakeNode {
  connect(): void {}
  disconnect(): void {}
}

/** GainNode (e os filtros do equalizador da faixa, que só precisam de `gain`). */
class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
  }
}

const audios: FakeAudio[] = []

/** <audio> de mentira, de 100 s: pronto na hora, e a busca termina na hora (`seeked`). */
class FakeAudio extends EventTarget {
  preload = ''
  src = ''
  readyState = 4
  paused = true
  ended = false
  duration = 100
  error = null
  private time = 0
  constructor() {
    super()
    audios.push(this)
  }
  get currentTime(): number {
    return this.time
  }
  set currentTime(value: number) {
    this.time = value
    this.dispatchEvent(new Event('seeked'))
  }
  play(): Promise<void> {
    this.paused = false
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
  }
  load(): void {}
  removeAttribute(): void {}
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('motor: emenda com plano', () => {
  /** A que sai: 100 s, emenda faltando 6 s (o ponto de hoje é 94 s). */
  const trackA = createCue({ id: 'a', name: 'A', assetId: 'a1', autoFollow: true, autoFollowSeconds: 6 })
  const trackB = createCue({ id: 'b', name: 'B', assetId: 'a2' })
  const plan: FollowPlan = { ...PHRASE, exitAt: 80 }
  const players: CuePlayer[] = []

  beforeEach(() => {
    audios.length = 0
    vi.stubGlobal('GainNode', FakeGain)
    vi.stubGlobal('BiquadFilterNode', FakeGain)
    vi.stubGlobal('Audio', FakeAudio)
  })

  afterEach(() => {
    for (const player of players) player.dispose()
    players.length = 0
    vi.unstubAllGlobals()
  })

  /** Um roteiro com A já tocando. `watchAt` leva A à posição, roda o vigia e diz quantos avisos de emenda vieram. */
  async function playingA() {
    const due: Array<{ cueId: string; channelId: string; due: FollowDue }> = []
    const registry = new AssetRegistry()
    registry.setBlob('a1', new Blob([new Uint8Array([1])]), 100)
    registry.setBlob('a2', new Blob([new Uint8Array([2])]), 100)
    const player = new CuePlayer({
      ctx: { currentTime: 10, state: 'running', createMediaElementSource: () => new FakeNode() } as unknown as AudioContext,
      output: new FakeNode() as unknown as AudioNode,
      registry,
      loopCrossfade: () => 1,
      onChange: () => undefined,
      notice: () => undefined,
      onFollowDue: (cueId, channelId, d) => due.push({ cueId, channelId, due: d }),
    })
    players.push(player)
    const id = player.play(trackA) ?? ''
    await flush()
    const audioA = audios[audios.length - 1]
    const watchAt = async (position: number): Promise<number> => {
      audioA.currentTime = position
      player.tick(10)
      await flush()
      return due.length
    }
    return { player, id, due, watchAt }
  }

  /** Arma B e emenda nela: a pré-armada foi usada? Em que posição abriu o <audio> novo (`null` = nenhum)? */
  async function followInto(b: Cue, followPlan: FollowPlan | null) {
    const { player, id } = await playingA()
    player.arm(b)
    await flush()
    const opened = audios.length
    expect(player.play(b, { from: id, crossfade: 3, plan: followPlan })).not.toBeNull()
    await flush()
    return {
      standbyUsed: player.armedCueId === null,
      openedAt: audios.length > opened ? audios[audios.length - 1].currentTime : null,
    }
  }

  it('o vigia emenda no ponto do plano, uma vez só, e não quando faltam N s', async () => {
    const { player, id, due, watchAt } = await playingA()
    player.setFollowPlan(id, plan)
    expect(await watchAt(79.9)).toBe(0)
    expect(await watchAt(80)).toBe(1)
    expect(await watchAt(94.5)).toBe(1) // o ponto de hoje (faltam 5,5 s) não emenda de novo
    expect(due[0]).toEqual({ cueId: 'a', channelId: id, due: { crossfade: 3, plan } })
  })

  it('plano retirado (null): volta à emenda de hoje, faltando N s', async () => {
    const { player, id, due, watchAt } = await playingA()
    player.setFollowPlan(id, plan)
    player.setFollowPlan(id, null)
    expect(await watchAt(80)).toBe(0)
    expect(await watchAt(94)).toBe(1)
    expect(due[0].due).toEqual({ crossfade: 6, plan: null })
  })

  it('com plano, a próxima toca num canal novo aberto em startAt, e a que sai abaixa junto', async () => {
    const { player, id } = await playingA()
    player.arm(trackB) // pré-armada no Trim In (0 s)
    await flush()
    const idB = player.play(trackB, { from: id, crossfade: 3, plan })
    await flush()
    expect(audios).toHaveLength(3) // A, a pré-armada e a nova
    expect(audios[2].currentTime).toBe(2)
    expect(player.infos().map((ch) => [ch.id, ch.status])).toEqual([
      [id, 'fading'],
      [idB, 'playing'],
    ])
  })

  it('a pré-armada (aberta no Trim In) só serve se o plano parte dele, com até 20 ms de diferença', async () => {
    const b = { ...trackB, trimIn: 1 }
    // Emenda de hoje: a pré-armada, como sempre.
    expect(await followInto(b, null)).toEqual({ standbyUsed: true, openedAt: null })
    expect(await followInto(b, { ...plan, startAt: 1.015 })).toEqual({ standbyUsed: true, openedAt: null })
    expect(await followInto(b, { ...plan, startAt: 1.03 })).toEqual({ standbyUsed: false, openedAt: 1.03 })
  })
})
