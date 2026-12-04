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

  it('"na batida" e "corte na batida" avisam no começo do pré-rolo (exitAt − 2), com a mesma tolerância de atraso', () => {
    const beat: FollowPlan = { ...PHRASE, kind: 'beat', preroll: 2 }
    const cut: FollowPlan = { ...PHRASE, kind: 'cut', preroll: 2 }
    expect(dueAt(37.98, beat)).toBeNull()
    expect(dueAt(38, beat)).toEqual({ crossfade: 3, plan: beat })
    expect(dueAt(38.25, beat)).toEqual({ crossfade: 3, plan: beat })
    expect(dueAt(38.3, beat)).toBeNull() // pulou para dentro do pré-rolo: vale a regra de hoje (faltam 21,7 s)
    expect(dueAt(37.98, cut)).toBeNull()
    expect(dueAt(38, cut)).toEqual({ crossfade: 3, plan: cut })
  })

  it('"suave na frase" avisa no ponto, sem pré-rolo, mesmo que o plano traga um', () => {
    const phrase: FollowPlan = { ...PHRASE, preroll: 2 }
    expect(dueAt(38, phrase)).toBeNull()
    expect(dueAt(40, phrase)).toEqual({ crossfade: 3, plan: phrase })
  })

  it('plano cuja troca passa do fim da região do canal (Trim mudou depois do plano): vale a regra de hoje', () => {
    const past: FollowPlan = { ...PHRASE, exitAt: 57.5 } // 57,5 + 3 > 60
    expect(dueAt(50, past)).toBeNull()
    expect(dueAt(54, past)).toEqual({ crossfade: 6, plan: null })
    expect(dueAt(57.5, past)).toEqual({ crossfade: 2.5, plan: null })
    const beat: FollowPlan = { ...past, kind: 'beat', preroll: 2 }
    expect(dueAt(55.5, beat)).toEqual({ crossfade: 4.5, plan: null })
    // Cabe certinho: vale o plano.
    const fits: FollowPlan = { ...PHRASE, exitAt: 57 }
    expect(dueAt(57, fits)).toEqual({ crossfade: 3, plan: fits })
    // Fim desconhecido: o plano vale.
    const unknownEnd = Number.POSITIVE_INFINITY
    expect(followDue({ followSeconds: 6, plan: PHRASE, position: 40, regionLength: unknownEnd, remaining: unknownEnd })).toEqual({
      crossfade: 3,
      plan: PHRASE,
    })
  })
})

// Web Audio de mentira (os testes rodam no Node): o bastante para tocar faixas no CuePlayer.

/** Parâmetro que guarda as rampas agendadas (só os pontos `linearRamp`, com o valor e a hora). */
class FakeParam {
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

class FakeNode {
  connect(): void {}
  disconnect(): void {}
}

/** Todos os ganhos criados, em ordem (o envelope de um disparo é o primeiro que ele cria). */
const gains: FakeGain[] = []

/** GainNode (e os filtros do equalizador da faixa, que só precisam de `gain`). */
class FakeGain extends FakeNode {
  readonly gain: FakeParam
  constructor(_ctx: unknown, options: { gain?: number } = {}) {
    super()
    this.gain = new FakeParam(options.gain ?? 1)
    gains.push(this)
  }
}

const audios: FakeAudio[] = []
/** Com `holdPlays`, o play() só resolve em `releasePlays()` (o play() demorado do <audio>). */
let holdPlays = false
const heldPlays: Array<() => void> = []
const releasePlays = (): void => {
  holdPlays = false
  for (const release of heldPlays.splice(0)) release()
}

/** <audio> de mentira, de 100 s: pronto na hora, e a busca termina na hora (`seeked`). */
class FakeAudio extends EventTarget {
  preload = ''
  src = ''
  readyState = 4
  paused = true
  ended = false
  duration = 100
  error = null
  playbackRate = 1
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
    if (holdPlays) {
      return new Promise((resolve) => {
        heldPlays.push(() => {
          this.paused = false
          resolve()
        })
      })
    }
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
    gains.length = 0
    holdPlays = false
    heldPlays.length = 0
    vi.stubGlobal('GainNode', FakeGain)
    vi.stubGlobal('BiquadFilterNode', FakeGain)
    vi.stubGlobal('Audio', FakeAudio)
  })

  afterEach(() => {
    for (const player of players) player.dispose()
    players.length = 0
    vi.unstubAllGlobals()
  })

  /**
   * Um roteiro com A já tocando (`fadeA` é o envelope dela). `watchAt` leva A à posição, roda o vigia
   * no relógio de agora (`ctx.currentTime`) e diz quantos avisos de emenda vieram.
   */
  async function playingA() {
    const due: Array<{ cueId: string; channelId: string; due: FollowDue }> = []
    const registry = new AssetRegistry()
    registry.setBlob('a1', new Blob([new Uint8Array([1])]), 100)
    registry.setBlob('a2', new Blob([new Uint8Array([2])]), 100)
    const ctx = { currentTime: 10, state: 'running', createMediaElementSource: () => new FakeNode() }
    const player = new CuePlayer({
      ctx: ctx as unknown as AudioContext,
      output: new FakeNode() as unknown as AudioNode,
      registry,
      loopCrossfade: () => 1,
      onChange: () => undefined,
      notice: () => undefined,
      onFollowDue: (cueId, channelId, d) => due.push({ cueId, channelId, due: d }),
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
    return { player, id, due, watchAt, ctx, fadeA: gains[fadeA].gain }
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

  describe('na batida: entrada alinhada', () => {
    /** Sai de A em 80 s, com troca de 3 s; B entra em 6 s (abre em 4 s, 2 s antes, e começa quando A passa de 77,97 s). */
    const beat: FollowPlan = { kind: 'beat', exitAt: 80, crossfade: 3, startAt: 6, preroll: 2, nextCueId: 'b' }

    /** Emenda em B na batida; devolve o canal de B e o envelope dele (o primeiro ganho que o disparo cria). */
    function followBeat(player: CuePlayer, from: string, b: Cue = trackB, followPlan: FollowPlan = beat) {
      const created = gains.length
      const idB = player.play(b, { from, crossfade: 3, plan: followPlan }) ?? ''
      return { idB, fadeB: gains[created].gain, audioB: audios[audios.length - 1] }
    }

    it('a próxima abre num canal novo (nunca a pré-armada), parada e muda, 2 s antes do ponto de entrada; a que sai continua', async () => {
      const { player, id } = await playingA()
      player.arm(trackB)
      await flush()
      const { idB, fadeB, audioB } = followBeat(player, id)
      await flush()
      expect(player.armedCueId).toBe('b')
      expect(audios).toHaveLength(3)
      expect(audioB.currentTime).toBe(4)
      expect(audioB.paused).toBe(true)
      expect(fadeB.ramps).toEqual([])
      expect(player.infos().map((ch) => [ch.id, ch.status])).toEqual([
        [id, 'playing'],
        [idB, 'loading'],
      ])
    })

    it('a entrada antes de 2 s depois do Trim In: abre no Trim In', async () => {
      const { player, id } = await playingA()
      const { audioB } = followBeat(player, id, { ...trackB, trimIn: 1 }, { ...beat, startAt: 2.5 })
      await flush()
      expect(audioB.currentTime).toBe(1)
    })

    it('B começa muda na hora dela; no ponto, A desce e B sobe juntas, agendadas no mesmo instante', async () => {
      const { player, id, watchAt, fadeA } = await playingA()
      const { idB, fadeB, audioB } = followBeat(player, id)
      await flush()
      await watchAt(77.96)
      expect(audioB.paused).toBe(true)
      await watchAt(77.98)
      expect(audioB.paused).toBe(false)
      expect(player.get(idB)?.status).toBe('playing')
      expect(fadeB.ramps).toEqual([]) // tocando, mas muda
      audioB.currentTime = 5.97 // alinhada
      await watchAt(79.97)
      expect(player.infos().map((ch) => ch.status)).toEqual(['fading', 'playing'])
      const up = fadeB.ramps
      const down = fadeA.ramps.slice(-up.length)
      expect(up).toHaveLength(16)
      expect(up[0].time).toBeCloseTo(10.03 + 3 / 16, 9) // a rampa começa em t0 = agora + (80 − 79,97)
      expect(up[15]).toEqual({ value: 1, time: up[15].time })
      expect(up[15].time).toBeCloseTo(13.03, 9)
      expect(down.map((p) => p.time)).toEqual(up.map((p) => p.time))
      expect(down[15].value).toBe(0)
    })

    it('longe e ainda com tempo: busca o ponto certo, e fica ocupada até a busca concluir', async () => {
      const { player, id, watchAt } = await playingA()
      const { idB, audioB } = followBeat(player, id)
      await flush()
      await watchAt(78) // B começa, em 4 s
      await watchAt(78.5) // alvo 4,5: B 0,5 s atrasada
      expect(player.get(idB)?.seeking).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(audioB.currentTime).toBeCloseTo(4.56, 9)
      expect(player.get(idB)?.seeking).toBe(false)
    })

    it('perto do ponto, fora do lugar: empurrada pela velocidade do <audio> (sem busca), que volta a 1', async () => {
      const { player, id, watchAt } = await playingA()
      const { audioB } = followBeat(player, id)
      await flush()
      await watchAt(78)
      audioB.currentTime = 5.95 // alvo 6 − (80 − 79,7) = 5,7: 250 ms adiantada, perto demais do ponto para buscar
      await watchAt(79.7)
      expect(audioB.playbackRate).toBe(0.9)
      audioB.currentTime = 6
      await watchAt(80)
      expect(audioB.playbackRate).toBe(1)
    })

    it('B ainda carregando no ponto da troca: as rampas ficam agendadas e B sobe quando o play() resolve', async () => {
      const { player, id, watchAt, ctx } = await playingA()
      const { idB, fadeB } = followBeat(player, id)
      await flush()
      holdPlays = true
      await watchAt(78) // B começa, mas o play() não resolve
      await watchAt(79.97)
      expect(player.infos().map((ch) => ch.status)).toEqual(['fading', 'loading'])
      expect(fadeB.ramps).toEqual([])
      ctx.currentTime = 10.5 // o play() resolve depois de t0 (10,03)
      releasePlays()
      await flush()
      expect(player.get(idB)?.status).toBe('playing')
      expect(fadeB.ramps).toHaveLength(16)
      expect(fadeB.ramps[0].time).toBeCloseTo(10.5 + 3 / 16, 9)
      expect(fadeB.ramps[15]).toEqual({ value: 1, time: 13.5 })
    })

    it('sem a faixa que sai: a próxima começa e entra já, com a troca do plano', async () => {
      const { player } = await playingA()
      const { idB, fadeB } = followBeat(player, 'ch-que-acabou')
      await flush()
      expect(player.get(idB)?.status).toBe('playing')
      expect(fadeB.ramps[15]).toEqual({ value: 1, time: 13 })
    })

    it('PARAR TUDO no pré-rolo: as duas param, e a próxima, ainda parada, nunca chega a tocar', async () => {
      const { player, id, watchAt } = await playingA()
      const { idB, audioB } = followBeat(player, id)
      await flush()
      player.stopAll()
      await watchAt(79.97)
      expect(player.get(idB)).toBeUndefined()
      expect(audioB.paused).toBe(true)
      expect(player.infos().map((ch) => [ch.id, ch.status])).toEqual([[id, 'stopping']])
    })
  })
})
