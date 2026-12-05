import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCue } from '../src/domain/defaults'
import type { LowerMode } from '../src/domain/types'
import { audios, installFakeAudio, removeFakeAudio, trackB, trackC } from './support/cuePlayerRig'
import { disposeLowerRigs, expectSmooth, lowerRig } from './support/lowerRig'

// Abaixar sem parar: os três jeitos do botão Abaixar ('fundo', 'mudo' e 'pausa') e o Subir, num disparo do
// roteiro. O som da faixa é o envelope vezes o Abaixar, lido no relógio do áudio: nunca salta e termina no volume
// certo. Emenda, Repetir trecho, troca na batida e o motor (ajustes e Abaixar tudo): tests/lowerEngine.test.ts.

beforeEach(() => {
  installFakeAudio()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  disposeLowerRigs()
  removeFakeAudio()
  vi.useRealTimers()
})

describe('Abaixar sem parar: os três jeitos e o Subir', () => {
  it('fundo: desce até o volume do fundo em rampa e segue tocando; Subir volta a 1 em rampa', async () => {
    const rig = await lowerRig()
    const changes = rig.changes()
    rig.channel()?.lower('fundo', 0.2, 2.5)
    expect(rig.changes()).toBeGreaterThan(changes) // o snapshot fica sabendo
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    const at = rig.audio.currentTime
    await rig.run(1.24)
    expect(rig.level()).toBeCloseTo(0.6, 1) // no meio da rampa de 2,5 s
    await rig.run(1.3)
    expect(rig.level()).toBeCloseTo(0.2, 9)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    expect(rig.audio.paused).toBe(false)
    expect(rig.audio.currentTime).toBeCloseTo(at + 2.54, 6) // segue tocando
    const raised = rig.changes()
    rig.channel()?.raise(2.5)
    expect(rig.changes()).toBeGreaterThan(raised)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    await rig.run(1.24)
    expect(rig.level()).toBeCloseTo(0.6, 1)
    await rig.run(1.3)
    expect(rig.level()).toBe(1)
    expectSmooth(rig.samples)
  })

  it('mudo: desce até 0 e segue tocando (a posição anda); Subir sobe até 1 de onde a faixa está', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('mudo', 0.2, 2.5)
    await rig.run(3)
    expect(rig.level()).toBe(0)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'mudo' })
    expect(rig.audio.paused).toBe(false)
    const at = rig.audio.currentTime
    rig.channel()?.raise(2.5)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    await rig.run(2.5)
    expect(rig.level()).toBeCloseTo(1, 9)
    expect(rig.audio.currentTime).toBeCloseTo(at + 2.5, 6) // sem busca nem pausa: de onde estava
    expectSmooth(rig.samples)
  })

  it('pausa: desce até 0 e então pausa no lugar; Subir retoma de onde parou, subindo até 1', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('pausa', 0.2, 2.5)
    await rig.run(2)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'pausa' }) // ainda descendo
    expect(rig.audio.paused).toBe(false)
    const changes = rig.changes()
    await rig.run(0.6)
    expect(rig.info()).toMatchObject({ status: 'paused', lowered: 'pausa' })
    expect(rig.changes()).toBeGreaterThan(changes)
    expect(rig.audio.paused).toBe(true)
    expect(rig.level()).toBe(0)
    const at = rig.audio.currentTime
    await rig.run(3)
    expect(rig.audio.currentTime).toBe(at) // parada no lugar
    rig.channel()?.raise(2.5)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    await rig.run(2.5)
    expect(rig.audio.paused).toBe(false)
    expect(rig.audio.currentTime).toBeCloseTo(at + 2.5, 6)
    expect(rig.level()).toBeCloseTo(1, 9)
    expectSmooth(rig.samples)
  })

  it('o Continuar numa faixa pausada pelo Abaixar vale o Subir: ela volta a tocar no volume normal, nunca muda', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('pausa', 0.2, 2.5)
    await rig.run(3)
    rig.channel()?.resume()
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    await rig.run(2.6)
    expect(rig.level()).toBe(1)
    expectSmooth(rig.samples)
  })

  it('faixa já pausada pelo operador: abaixar e subir não a tiram da pausa (Subir devolve a pausa dela)', async () => {
    const rig = await lowerRig()
    rig.channel()?.pause()
    await rig.run(0.1)
    for (const mode of ['fundo', 'pausa'] as const) {
      rig.channel()?.lower(mode, 0.2, 2.5)
      await rig.run(3)
      expect(rig.info()).toMatchObject({ status: 'paused', lowered: mode })
      rig.channel()?.raise(2.5)
      await rig.run(3)
      expect(rig.info()).toMatchObject({ status: 'paused', lowered: null })
      expect(rig.audio.paused).toBe(true)
    }
    rig.channel()?.resume()
    await rig.run(0.1)
    expect(rig.level()).toBe(1)
  })
})

describe('Abaixar de novo e Subir no meio da rampa', () => {
  it('abaixar de novo troca de jeito do ganho de agora: fundo → mudo → fundo; da pausa para o fundo a faixa volta a tocar', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('fundo', 0.2, 2.5)
    await rig.run(3)
    rig.channel()?.lower('mudo', 0.2, 2.5)
    expect(rig.info()?.lowered).toBe('mudo')
    await rig.run(3)
    expect(rig.level()).toBe(0)
    rig.channel()?.lower('fundo', 0.3, 2.5)
    await rig.run(3)
    expect(rig.level()).toBeCloseTo(0.3, 9)
    rig.channel()?.lower('pausa', 0.3, 2.5)
    await rig.run(3)
    expect(rig.info()).toMatchObject({ status: 'paused', lowered: 'pausa' })
    const at = rig.audio.currentTime
    rig.channel()?.lower('fundo', 0.2, 2.5)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    await rig.run(3)
    expect(rig.level()).toBeCloseTo(0.2, 9)
    expect(rig.audio.currentTime).toBeCloseTo(at + 3, 6)
    expectSmooth(rig.samples)
  })

  it.each<LowerMode>(['fundo', 'mudo', 'pausa'])('%s: Subir no meio da descida sobe do ganho de agora, sem salto (e a pausa não vem)', async (mode) => {
    const rig = await lowerRig()
    rig.channel()?.lower(mode, 0.2, 2.5)
    await rig.run(1.2)
    const middle = rig.level()
    expect(middle).toBeGreaterThan(0.3)
    expect(middle).toBeLessThan(0.9)
    rig.channel()?.raise(2.5)
    expect(rig.level()).toBeCloseTo(middle, 9)
    await rig.run(4)
    expect(rig.level()).toBe(1)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    expect(rig.audio.paused).toBe(false)
    expectSmooth(rig.samples)
  })

  it('abaixar e subir várias vezes seguidas, no meio das rampas: nunca salta e o volume final é sempre o certo', async () => {
    const rig = await lowerRig()
    const steps: Array<[LowerMode | 'subir', number, 'playing' | 'paused']> = [
      ['fundo', 0.5, 'playing'],
      ['subir', 0.3, 'playing'],
      ['mudo', 1, 'playing'],
      ['fundo', 0.4, 'playing'],
      ['subir', 0.2, 'playing'],
      ['pausa', 1.1, 'playing'], // ainda descendo
      ['subir', 0.5, 'playing'],
      ['pausa', 2.7, 'paused'],
      ['mudo', 0.6, 'playing'], // da pausa para o mudo: volta a tocar, muda
      ['fundo', 3, 'playing'],
    ]
    for (const [command, wait, status] of steps) {
      if (command === 'subir') rig.channel()?.raise(2.5)
      else rig.channel()?.lower(command, 0.2, 2.5)
      await rig.run(wait)
      expect(rig.info()).toMatchObject({ status, lowered: command === 'subir' ? null : command })
    }
    expect(rig.level()).toBeCloseTo(0.2, 9)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: 'fundo' })
    rig.channel()?.raise(2.5)
    await rig.run(2.6)
    expect(rig.level()).toBe(1)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: null })
    expectSmooth(rig.samples)
  })
})

describe('os fades da faixa e a pausa do operador seguem valendo com ela abaixada', () => {
  it('fade-in: abaixar no meio da subida não a corta; o som chega ao fundo quando o fade-in termina', async () => {
    const rig = await lowerRig(createCue({ id: 'f', name: 'F', assetId: 'a1', fadeIn: 4 })) // sobe de 10 a 14 s
    rig.channel()?.lower('fundo', 0.2, 2.5)
    await rig.run(4.2)
    expect(rig.level(12.6)).toBeCloseTo(0.65 * 0.2, 9) // a descida acabou, o fade-in ainda sobe
    expect(rig.level()).toBeCloseTo(0.2, 9)
    expectSmooth(rig.samples)
  })

  it('saída gradual e fim: no fundo, a faixa sai do fundo até zero e termina como hoje', async () => {
    const rig = await lowerRig(createCue({ id: 'g', name: 'G', assetId: 'a1', trimOut: 14, fadeOut: 2 }))
    rig.audio.currentTime = 10
    rig.channel()?.lower('fundo', 0.2, 1)
    await rig.run(1.5)
    expect(rig.level()).toBeCloseTo(0.2, 9)
    await rig.run(1)
    expect(rig.info()?.status).toBe('fading') // a saída gradual (de 12 a 14 s)
    expect(rig.level()).toBeLessThan(0.2)
    await rig.run(2)
    expect(rig.channel()).toBeUndefined()
    expect(rig.level()).toBe(0)
    expectSmooth(rig.samples)
  })

  it.each([
    ['fundo', 0.2],
    ['mudo', 0],
  ] as const)('pausar e continuar uma faixa no %s: ela volta abaixada, do jeito que estava (o Continuar não sobe)', async (mode, level) => {
    const rig = await lowerRig()
    rig.channel()?.lower(mode, 0.2, 2.5)
    await rig.run(3)
    rig.channel()?.pause()
    await rig.run(1)
    expect(rig.info()).toMatchObject({ status: 'paused', lowered: mode })
    rig.channel()?.resume()
    await rig.run(1)
    expect(rig.info()).toMatchObject({ status: 'playing', lowered: mode })
    expect(rig.level()).toBeCloseTo(level, 9) // os micro-fades da pausa e da volta são os de sempre
    expect(Math.max(...rig.samples.slice(150))).toBeLessThanOrEqual(level + 1e-9)
  })
})

describe('Abaixar e parar, Parar tudo e Abaixar e parar tudo com faixas abaixadas', () => {
  it.each(['stopAll', 'fadeAll', 'fadeOut'] as const)(
    '%s: as três (no fundo, muda e pausada) param, sem segmento aberto e sem subir antes de sair',
    async (command) => {
      const rig = await lowerRig()
      const b = await rig.play(trackB)
      const c = await rig.play(trackC)
      rig.channel()?.lower('fundo', 0.2, 2.5)
      b.channel()?.lower('mudo', 0.2, 2.5)
      c.channel()?.lower('pausa', 0.2, 2.5)
      await rig.run(3)
      expect(c.info()?.status).toBe('paused')
      for (const track of [rig, b, c]) track.samples.length = 0
      if (command === 'stopAll') rig.player.stopAll()
      else if (command === 'fadeAll') rig.player.fadeAll(2)
      else for (const track of [rig, b, c]) track.channel()?.fadeOut(2)
      await rig.run(2.5)
      expect(rig.player.infos()).toEqual([])
      expect(audios.every((audio) => audio.closed)).toBe(true)
      expect(Math.max(...rig.samples)).toBeLessThanOrEqual(0.2 + 1e-9) // do fundo a zero, nunca sobe
      expect(Math.max(...b.samples, ...c.samples)).toBe(0)
      if (command !== 'stopAll') expectSmooth(rig.samples) // o Parar tudo é o micro-fade de 20 ms, de propósito
    },
  )

  it('Subir numa faixa que já está saindo (Abaixar e parar) não a traz de volta: ela sai do fundo até zero', async () => {
    const rig = await lowerRig()
    rig.channel()?.lower('fundo', 0.2, 2.5)
    await rig.run(3)
    rig.channel()?.fadeOut(2)
    await rig.run(0.5)
    rig.channel()?.raise(2.5)
    await rig.run(2)
    expect(rig.channel()).toBeUndefined()
    expect(Math.max(...rig.samples.slice(150))).toBeLessThanOrEqual(0.2 + 1e-9)
  })
})
