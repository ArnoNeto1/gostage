import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MICRO_FADE } from '../src/audio/constants'
import type { FollowPlan } from '../src/audio/followPlan'
import { audios, holdPlays, installFakeAudio, releasePlays, removeFakeAudio } from './support/cuePlayerRig'
import { disposeVampRigs, expectExactTurn, LEAD, live, playingVamp, segmentGain, vampCue } from './support/vampRig'

// Repetir trecho no motor: a introdução toca uma vez e o trecho [10, 14] repete com volta exata (o próximo
// segmento alinhado e uma passagem de 30 ms agendada para acabar em vampEnd), até o TOCAR (`exitVamp`).
// Os comandos do operador e a emenda: tests/vampCommands.test.ts.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  releasePlays()
  disposeVampRigs()
  removeFakeAudio()
  vi.useRealTimers()
})

describe('repetir trecho: a volta exata', () => {
  it('a introdução toca uma vez; depois volta em vampEnd, de novo e de novo, alinhada e com a passagem acabando nele', async () => {
    const rig = await playingVamp()
    expect(rig.info()?.vamp).toBe('repeating')
    await rig.run(1 + 3 * 4 + 1) // a introdução (9 → 10), três voltas e mais 1 s
    expect(rig.turns).toHaveLength(3)
    for (const turn of rig.turns) expectExactTurn(turn)
    // Depois da primeira volta, nunca mais antes do pré-rolo do próximo (a introdução não volta).
    const after = rig.history.filter((h) => h.now >= rig.turns[0].now).map((h) => h.position ?? 0)
    expect(Math.min(...after)).toBeGreaterThanOrEqual(10 - LEAD - 1e-9)
    // Os segmentos se revezam: o que saiu da passagem, já mudo, espera parado como o próximo (só dois <audio>).
    expect(audios).toHaveLength(2)
    expect(live()).toHaveLength(2)
    expect(audios.filter((audio) => !audio.paused)).toEqual([rig.current()])
    expect(rig.info()?.vamp).toBe('repeating')
  })

  it('o próximo segmento abre parado em vampStart − 0,5 e só começa (mudo) quando o atual chega a vampEnd − 0,5 − 30 ms', async () => {
    const rig = await playingVamp()
    await rig.at(12.5)
    const next = rig.next()
    expect(next?.currentTime).toBeCloseTo(9.5, 9)
    expect(next?.paused).toBe(true)
    expect(segmentGain(next!).value).toBe(0)
    await rig.until(() => !next!.paused)
    expect(rig.position()).toBeGreaterThanOrEqual(14 - 0.5 - 0.03)
    expect(rig.position()).toBeLessThan(14 - 0.5 - 0.03 + 0.02 + 1e-9)
    expect(segmentGain(next!).ramps).toEqual([]) // mudo até a passagem
  })

  it('faixa a 1,05 (a próxima de uma troca na batida): o próximo segue a velocidade do atual e a passagem acaba em vampEnd no relógio', async () => {
    const rig = await playingVamp()
    rig.channel()?.setRate(1.05)
    await rig.until(() => rig.turns.length === 1)
    expectExactTurn(rig.turns[0], 10, 14, 1.05)
    expect(rig.turns[0].fresh.playbackRate).toBe(1.05) // sem o empurrão: o atual de novo
  })

  it('a velocidade do atual muda no meio do alinhamento (voltando a 1): o próximo acompanha no passo seguinte', async () => {
    const rig = await playingVamp()
    rig.channel()?.setRate(1.05)
    await rig.at(13.6)
    const next = rig.next()!
    expect(next.paused).toBe(false)
    rig.channel()?.setRate(1.04)
    await rig.step()
    expect([1, 0.9, 1.1].map((nudge) => 1.04 * nudge)).toContainEqual(next.playbackRate)
    await rig.until(() => rig.turns.length === 1)
    expectExactTurn(rig.turns[0], 10, 14, 1.04)
  })
})

describe('repetir trecho: sair da repetição', () => {
  it('antes do agendamento: o próximo fecha, sem nova volta; o atual passa de vampEnd e o estado vai a off, com aviso', async () => {
    const rig = await playingVamp()
    await rig.at(13.6)
    const next = rig.next()!
    expect(next.paused).toBe(false) // tocando mudo, alinhando
    const changes = rig.changes()
    rig.channel()?.exitVamp()
    expect(rig.info()?.vamp).toBe('exiting')
    expect(rig.changes()).toBe(changes + 1)
    expect(next.closed).toBe(true)
    await rig.run(1)
    expect(rig.changes()).toBe(changes + 2) // e a ida a off também avisa
    expect(rig.turns).toHaveLength(0)
    const off = rig.history.findIndex((h) => h.vamp === 'off')
    expect(rig.history[off].position).toBeGreaterThanOrEqual(14)
    expect(rig.history[off - 1].position).toBeLessThan(14)
    expect(rig.position()).toBeGreaterThan(14.5)
    expect(live()).toEqual([rig.current()])
  })

  it('depois do agendamento (faltando menos de 75 ms): a volta acontece, e a saída vale na chegada seguinte', async () => {
    const rig = await playingVamp()
    await rig.until(() => rig.turns.length === 1)
    rig.channel()?.exitVamp()
    expect(rig.info()?.vamp).toBe('exiting')
    await rig.run(3.5)
    expect(rig.info()?.vamp).toBe('exiting')
    await rig.run(1)
    expect(rig.turns).toHaveLength(1)
    expectExactTurn(rig.turns[0])
    expect(rig.info()?.vamp).toBe('off')
    expect(rig.position()).toBeGreaterThan(14)
  })

  it('TOCAR antes da primeira volta (na introdução): nenhuma volta; a faixa segue reta', async () => {
    const rig = await playingVamp()
    await rig.at(9.5)
    rig.channel()?.exitVamp()
    await rig.run(6)
    expect(rig.turns).toHaveLength(0)
    expect(rig.info()?.vamp).toBe('off')
    expect(audios).toHaveLength(1) // nem chegou a abrir o próximo
  })

  it('a história inteira: duas voltas, o TOCAR, segue depois de vampEnd até o fim e todos os segmentos fecham', async () => {
    const rig = await playingVamp({ ...vampCue, trimOut: 16 })
    const states: string[] = [rig.info()?.vamp ?? '']
    await rig.until(() => rig.turns.length === 2)
    await rig.run(1)
    rig.channel()?.exitVamp()
    states.push(rig.info()?.vamp ?? '')
    const exitedAt = rig.history.length
    await rig.until(() => rig.channel() === undefined, 10)
    for (const h of rig.history.slice(exitedAt)) if (h.vamp && h.vamp !== states.at(-1)) states.push(h.vamp)
    expect(states).toEqual(['repeating', 'exiting', 'off'])
    expect(rig.turns).toHaveLength(2)
    for (const turn of rig.turns) expectExactTurn(turn)
    expect(rig.history.at(-1)?.position).toBeNull()
    expect(audios.every((audio) => audio.closed)).toBe(true)
  })
})

describe('repetir trecho: o trecho preso à região tocada', () => {
  it('vampEnd além do fim real do arquivo (sem Fim): o trecho acaba no fim do arquivo e a volta acontece lá', async () => {
    const rig = await playingVamp({ ...vampCue, trimIn: 95, vampStart: 96, vampEnd: 150 })
    expect(rig.info()?.vamp).toBe('repeating')
    await rig.run(1 + 4 + 0.5)
    expect(rig.turns).toHaveLength(1)
    expectExactTurn(rig.turns[0], 96, 100)
  })

  it('Fim mudado para dentro do trecho: a volta acontece no Fim', async () => {
    const rig = await playingVamp({ ...vampCue, trimOut: 12 })
    await rig.run(1 + 2 + 0.5)
    expect(rig.turns).toHaveLength(1)
    expectExactTurn(rig.turns[0], 10, 12)
  })

  it.each([
    ['menor que 1 s depois de preso ao fim do arquivo', { trimIn: 98, vampStart: 99.5, vampEnd: 150 }],
    ['menor que 1 s depois de preso ao Fim', { trimOut: 10.5 }],
  ])('trecho %s: desligado desde o começo, toca como uma faixa comum', async (_name, change) => {
    const rig = await playingVamp({ ...vampCue, ...change })
    await rig.run(0.1)
    expect(rig.info()?.vamp).toBe('off')
    await rig.run(2)
    expect(rig.turns).toHaveLength(0)
  })

  it('faixa pré-armada e editada antes do TOCAR: vale o trecho de agora (o canal pré-armado se atualiza)', async () => {
    const rig = await playingVamp({ ...vampCue, vampEnd: 12 }, vampCue)
    await rig.run(1 + 2 + 0.5)
    expect(rig.turns).toHaveLength(1)
    expectExactTurn(rig.turns[0], 10, 12)
  })

  it('faixa pré-armada com trecho e desligado antes do TOCAR: não repete', async () => {
    const rig = await playingVamp({ ...vampCue, vamp: false }, vampCue)
    expect(rig.info()?.vamp).toBe('off')
    await rig.run(6)
    expect(rig.turns).toHaveLength(0)
    expect(rig.position()).toBeGreaterThan(14.5)
  })

  it('a faixa que abre depois do trecho (emenda que entra além dele): a repetição já nasce desligada', async () => {
    const rig = await playingVamp()
    const plan: FollowPlan = { kind: 'phrase', exitAt: 0, crossfade: 1, startAt: 15, preroll: 0, rate: 1, nextCueId: 'v2' }
    const idLate = rig.player.play({ ...vampCue, id: 'v2' }, { from: 'nenhum', crossfade: 1, plan }) ?? ''
    expect(rig.player.get(idLate)?.toInfo().vamp).toBe('off')
  })
})

describe('repetir trecho: sem o próximo a tempo', () => {
  it('o play() do próximo não resolve: a volta sai por busca no fim do trecho; o próximo para na abertura e serve à volta seguinte, exata', async () => {
    const rig = await playingVamp()
    await rig.at(13.4)
    const stuck = rig.next()!
    holdPlays()
    await rig.at(13.99)
    await rig.run(0.2)
    expect(stuck.closed).toBe(false) // sem <audio> novo: ele fica para a volta seguinte
    expect(stuck.paused).toBe(true)
    expect(stuck.currentTime).toBeCloseTo(9.5, 9)
    expect(rig.turns).toHaveLength(0)
    const back = rig.history.findIndex((h, i) => i > 0 && (h.position ?? 0) < (rig.history[i - 1].position ?? 0) - 1)
    expect(rig.history[back - 1].position).toBeGreaterThanOrEqual(14 - MICRO_FADE - 1e-9) // a busca sai faltando até 20 ms
    expect(rig.history[back].position).toBeCloseTo(10, 1)
    // Micro-fade antes da busca e de volta depois dela, no segmento atual.
    expect(segmentGain(rig.current()!).ramps.slice(-2).map((ramp) => ramp.value)).toEqual([0, 1])
    releasePlays()
    await rig.run(4.2)
    expect(rig.turns).toHaveLength(1)
    expect(rig.turns[0].fresh).toBe(stuck)
    expectExactTurn(rig.turns[0])
    expect(audios).toHaveLength(2)
  })

  /** A posição voltou por busca (o mesmo segmento): o índice do passo, em `history`. */
  const jumpBack = (history: Array<{ position: number | null }>): number =>
    history.findIndex((h, i) => i > 0 && (h.position ?? 0) < (history[i - 1].position ?? 0) - 1)

  it('retomar perto demais do fim para alinhar (longe do alvo no agendamento): a volta dessa vez sai por busca', async () => {
    const rig = await playingVamp()
    await rig.at(13.65)
    rig.channel()?.pause()
    await rig.run(0.5)
    rig.channel()?.resume()
    await rig.until(() => rig.next() !== undefined && !rig.next()!.paused)
    const late = rig.next()!
    await rig.at(13.99)
    await rig.run(0.2)
    expect(late.closed).toBe(false) // parado na abertura, para a volta seguinte
    expect(late.paused).toBe(true)
    expect(rig.turns).toHaveLength(0)
    expect(rig.history[jumpBack(rig.history)].position).toBeCloseTo(10, 1)
    await rig.run(4.2)
    expect(rig.turns).toHaveLength(1)
    expect(rig.turns[0].fresh).toBe(late)
    expectExactTurn(rig.turns[0])
  })

  it('erro de mídia no próximo: a faixa segue (não é fatal) e a volta dessa vez sai por busca', async () => {
    const rig = await playingVamp()
    await rig.at(13.6)
    const broken = rig.next()!
    broken.dispatchEvent(new Event('error'))
    expect(broken.closed).toBe(true)
    await rig.at(13.99)
    await rig.run(0.2)
    expect(rig.channel()?.status).toBe('playing')
    expect(rig.turns).toHaveLength(0)
    expect(rig.history[jumpBack(rig.history)].position).toBeCloseTo(10, 1)
    expect(rig.info()?.vamp).toBe('repeating')
  })
})
