import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'
import { ALIGN_TOLERANCE } from '../src/audio/beatAlign'
import { CuePlayer } from '../src/audio/CuePlayer'
import { TURN_PREVIEW_SECONDS, buildPreviewCue, turnPreview } from '../src/audio/decisions'
import { PreviewOutput } from '../src/audio/PreviewOutput'
import type { ChannelStatus, OutputState } from '../src/audio/types'
import { VAMP_EXACT_FROM } from '../src/audio/vampTurn'
import { createCue } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { audios, FakeNode, installFakeAudio, removeFakeAudio, setPlayLatency } from './support/cuePlayerRig'
import { STEP, disposeVampRigs, playingVamp, vampCue } from './support/vampRig'

// "Ouvir a volta" (Repetir trecho no editor): a prévia que mantém o trecho, de max(vampStart, vampEnd − 3) até
// 3 s depois de vampStart, passando por uma volta. E o limite do aviso do trecho colado no começo do arquivo,
// conferido no motor de verdade.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  for (const player of players.splice(0)) player.dispose()
  disposeVampRigs()
  removeFakeAudio()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Arquivo de 100 s; o trecho repete de 10 a 20 s. */
const marcha = createCue({ id: 'm', name: 'Marcha', assetId: 'm1', vamp: true, vampStart: 10, vampEnd: 20 })

describe('"Ouvir a volta": de onde parte e onde para', () => {
  it('parte 3 s antes do fim do trecho e para 3 s depois do começo dele', () => {
    expect(TURN_PREVIEW_SECONDS).toBe(3)
    expect(turnPreview(marcha, 100)).toEqual({ from: 17, stopAt: 13, end: 20 })
  })

  it('trecho de menos de 3 s: parte do começo do trecho', () => {
    expect(turnPreview({ ...marcha, vampEnd: 12 }, 100)).toEqual({ from: 10, stopAt: 13, end: 12 })
  })

  it('o trecho preso à região tocada (um Trim Out antes do fim do trecho encurta o trecho)', () => {
    expect(turnPreview({ ...marcha, trimOut: 18 }, 100)).toEqual({ from: 15, stopAt: 13, end: 18 })
    expect(turnPreview({ ...marcha, vampEnd: 120 }, 100)).toEqual({ from: 97, stopAt: 13, end: 100 })
  })

  it('sem trecho (desligado, ou menor que o mínimo dentro da região): não há volta para ouvir', () => {
    expect(turnPreview({ ...marcha, vamp: false }, 100)).toBeNull()
    expect(turnPreview({ ...marcha, trimOut: 10.5 }, 100)).toBeNull()
  })
})

describe('a cue da prévia', () => {
  it('"Ouvir a volta" mantém o trecho e o corte da faixa (a volta vai a vampStart, não ao ponto de partida)', () => {
    const cue = { ...marcha, trimIn: 4, trimOut: 60, loop: false, autoFollow: true }
    expect(buildPreviewCue(cue, 'turn', 6, 100)).toMatchObject({
      id: 'preview:m',
      trimIn: 4,
      trimOut: 60,
      vamp: true,
      vampStart: 10,
      vampEnd: 20,
      loop: false,
      autoFollow: false,
      transition: 'overlap',
      fadeIn: 0,
    })
  })

  it('a prévia comum (começo, final, ponto da onda) continua sem o trecho', () => {
    expect(buildPreviewCue(marcha, 'start', 6, 100).vamp).toBe(false)
    expect(buildPreviewCue(marcha, 'end', 6, 100).vamp).toBe(false)
    expect(buildPreviewCue(marcha, 15, 6, 100).vamp).toBe(false)
  })
})

const players: CuePlayer[] = []
const OUTPUTS: OutputState = { supported: false, deviceId: '', activeDeviceId: '', devices: [], labelsAvailable: false, missing: false }

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

/**
 * A prévia nas caixas do evento, com o roteiro de verdade (CuePlayer → CueChannel → SegmentDeck) e o Web Audio
 * de mentira. Relógio na mão: cada passo anda 20 ms, roda o vigia do roteiro e o da prévia, e anota a posição e
 * o estado do canal da prévia.
 */
function previewRig() {
  const registry = new AssetRegistry()
  registry.setBlob('m1', new Blob([new Uint8Array([1])]), 100)
  const ctx = { currentTime: 10, state: 'running', createMediaElementSource: () => new FakeNode() }
  const player = new CuePlayer({
    ctx: ctx as unknown as AudioContext,
    output: new FakeNode() as unknown as AudioNode,
    registry,
    loopCrossfade: () => 1,
    onChange: () => undefined,
    notice: () => undefined,
    onFollowDue: () => undefined,
    onFollowCommitted: () => undefined,
  })
  players.push(player)
  const preview = new PreviewOutput(registry, {
    main: () => ({ ctx: ctx as unknown as AudioContext, player }),
    resumeMain: () => undefined,
    outputs: () => OUTPUTS,
    onChange: () => undefined,
    notice: () => undefined,
  })
  let id: string | null = null
  const history: Array<{ position: number; status: ChannelStatus }> = []
  const channel = () => (id === null ? undefined : player.get(id))

  const step = async (): Promise<void> => {
    ctx.currentTime += STEP
    for (const audio of audios) audio.advance(STEP)
    player.tick(ctx.currentTime)
    preview.tick()
    await settle()
    vi.advanceTimersByTime(STEP * 1000)
    await settle()
    const ch = channel()
    const position = ch?.readPosition()
    if (ch && position !== null && position !== undefined) history.push({ position, status: ch.status })
  }

  /** "Ouvir a volta" e o relógio andando até a prévia acabar sozinha. Devolve quanto ela durou (s). */
  const listen = async (cue: Cue, maxSeconds = 30): Promise<number> => {
    id = await preview.play(cue, 'turn', 6)
    await settle()
    expect(id).not.toBeNull()
    for (let n = 0; n < Math.round(maxSeconds / STEP); n++) {
      if (!channel()) return n * STEP
      await step()
    }
    throw new Error('a prévia não acabou')
  }

  /** As voltas: os passos em que a posição voltou mais de meio segundo (antes e depois). */
  const drops = (): Array<{ from: number; to: number }> =>
    history.flatMap((h, i) => (i > 0 && h.position < history[i - 1].position - 0.5 ? [{ from: history[i - 1].position, to: h.position }] : []))

  return { player, preview, history, channel, step, listen, drops, id: () => id }
}

describe('"Ouvir a volta" no motor de verdade', () => {
  it('trecho de 10 s: abre em vampEnd − 3, dá uma volta exata e para 3 s depois de vampStart, com a saída gradual acabando nele', async () => {
    const rig = previewRig()
    const seconds = await rig.listen(marcha)
    expect(rig.history[0].position).toBeCloseTo(17, 1)
    const [turn, ...more] = rig.drops()
    expect(more).toHaveLength(0)
    // Volta exata: o próximo entra no ponto certo em relação ao atual (o atual andou mais um passo até a volta).
    expect(turn.from).toBeGreaterThan(19.85)
    expect(Math.abs(turn.to - (10 + turn.from + STEP - 20))).toBeLessThanOrEqual(ALIGN_TOLERANCE + 1e-9)
    // A saída gradual (0,5 s) começa a 0,5 s do ponto de parar e acaba nele.
    const fading = rig.history.find((h) => h.status === 'fading')
    expect(fading?.position).toBeGreaterThanOrEqual(12.5 - 1e-9)
    expect(fading?.position).toBeLessThan(12.55)
    expect(rig.history.at(-1)?.position).toBeLessThanOrEqual(13.06)
    expect(seconds).toBeGreaterThan(5.9)
    expect(seconds).toBeLessThan(6.2)
  })

  it('trecho curto (2 s): uma volta só; depois segue reto, passa do fim do trecho e para 3 s depois de vampStart', async () => {
    const rig = previewRig()
    await rig.listen({ ...marcha, vampEnd: 12 })
    expect(rig.history[0].position).toBeCloseTo(10, 1)
    expect(rig.drops()).toHaveLength(1)
    const afterTurn = rig.history.slice(rig.history.findIndex((h, i) => i > 0 && h.position < rig.history[i - 1].position - 0.5))
    expect(Math.max(...afterTurn.map((h) => h.position))).toBeGreaterThan(12.9)
    expect(rig.history.at(-1)?.position).toBeLessThanOrEqual(13.06)
  })

  it('trecho de exatamente 3 s: não fica repetindo no ponto de parar (ele cai no fim do trecho)', async () => {
    const rig = previewRig()
    await rig.listen({ ...marcha, vampEnd: 13 })
    expect(rig.drops()).toHaveLength(1)
    expect(rig.history.at(-1)?.position).toBeLessThanOrEqual(13.06)
  })

  it('trecho colado no começo do arquivo: a volta sai pela busca e a prévia para do mesmo jeito', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rig = previewRig()
    await rig.listen({ ...marcha, vampStart: 0, vampEnd: 4 })
    expect(rig.history[0].position).toBeCloseTo(1, 1)
    expect(rig.drops()).toHaveLength(1)
    expect(rig.history.at(-1)?.position).toBeLessThanOrEqual(3.06)
  })

  it('parar a prévia no meio: o canal sai e o vigia esquece a volta', async () => {
    const rig = previewRig()
    await rig.preview.play(marcha, 'turn', 6)
    await settle()
    for (let n = 0; n < 50; n++) await rig.step()
    rig.preview.stop()
    for (let n = 0; n < 50; n++) await rig.step()
    expect(rig.channel()).toBeUndefined()
    expect(rig.player.activeCount()).toBe(0)
  })

  it('a prévia comum de uma faixa com trecho toca reta (sem volta)', async () => {
    const rig = previewRig()
    const id = await rig.preview.play({ ...marcha, trimIn: 8 }, 'start', 6)
    expect(rig.player.get(id ?? '')?.toInfo().vamp).toBe('off')
  })
})

describe('o aviso do trecho colado no começo do arquivo bate com o motor', () => {
  it('com o trecho começando no limite do aviso (0,1 s), as voltas já saem exatas, mesmo com o play() lento', async () => {
    setPlayLatency(0.019)
    const rig = await playingVamp({ ...vampCue, trimIn: 0, vampStart: VAMP_EXACT_FROM, vampEnd: VAMP_EXACT_FROM + 4 })
    await rig.run(3 * 4 + 0.5)
    expect(rig.turns).toHaveLength(3)
    expect(rig.seekTurns()).toBe(0)
  })

  it('colado de verdade (0,03 s): as voltas saem pela busca', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rig = await playingVamp({ ...vampCue, trimIn: 0, vampStart: 0.03, vampEnd: 4.03 })
    await rig.run(3 * 4 + 0.5)
    expect(rig.turns).toHaveLength(0)
    expect(rig.seekTurns()).toBe(3)
  })
})
