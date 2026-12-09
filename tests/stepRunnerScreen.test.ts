import { beforeEach, describe, expect, it } from 'vitest'
import { StepRunner } from '../src/app/stepRunner'
import { channel, fake, L, music, step, type Fake } from './fakeStepDeps'

// Linhas Foto e Sequência de fotos no TOCAR: mostram no telão, não param música e a seleção desce.

let f: Fake
let runner: StepRunner

beforeEach(() => {
  f = fake()
  runner = new StepRunner(f)
  f.select = (listId, id) => {
    f.selected = id
    runner.selectionChanged(listId, id)
  }
})

describe('Foto e Sequência no roteiro', () => {
  it('photo row shows and advances without stopping music', () => {
    f.list = [music('m', 'M'), step('p', { kind: 'photo', assetId: 'logo' }), music('n', 'N')]
    f.live = [channel('a', 'm', 'playing')]
    f.selected = 'p'
    expect(runner.fireLine(L, 1)).toBe(true)
    expect(f.shown).toEqual([{ kind: 'photo', id: 'p', assetId: 'logo' }])
    expect(f.selected).toBe('n')
    expect(f.leveled).toEqual([])
    expect(f.played).toEqual([])
    expect(f.done).toEqual(['p'])
    expect(f.notices).toEqual([])
  })

  it('slideshow row shows with startedAt', () => {
    f.clock = 4200
    f.list = [step('s', { kind: 'slideshow', assetIds: ['a', 'b'], seconds: 7 }), music('n', 'N')]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.shown).toEqual([{ kind: 'slideshow', id: 's', assetIds: ['a', 'b'], seconds: 7, startedAt: 4200 }])
    expect(f.selected).toBe('n')
  })

  it('photo row without asset warns and advances', () => {
    f.list = [step('p', { kind: 'photo', assetId: null }), music('n', 'N')]
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.shown).toEqual([])
    expect(f.notices).toEqual([['warning', '"p" não tem foto e foi pulada', 'p']])
    expect(f.selected).toBe('n')
    expect(f.done).toEqual([])
  })

  it('sequência sem fotos: aviso e a seleção desce', () => {
    f.list = [step('s', { kind: 'slideshow', assetIds: [], seconds: 5 }), music('n', 'N')]
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.shown).toEqual([])
    expect(f.notices).toEqual([['warning', '"s" não tem fotos e foi pulada', 's']])
    expect(f.selected).toBe('n')
  })

  it('Esperar depois de uma Foto conta já (a foto não tem fim)', () => {
    f.list = [step('p', { kind: 'photo', assetId: 'logo' }), step('w', { kind: 'wait', seconds: 3, from: 'end' }), music('n', 'N')]
    f.live = [channel('a', 'outra', 'playing')]
    runner.fireLine(L, 0)
    expect(f.selected).toBe('n')
    expect(f.view?.phase).toBe('count')
    expect(f.view?.fireAt).toBe(f.clock + 3000)
  })

  it('Tocar juntas com uma Foto: a foto entra junto das músicas', () => {
    f.list = [
      step('g', { kind: 'group', count: 2 }),
      step('p', { kind: 'photo', assetId: 'logo' }),
      music('m', 'M'),
      music('n', 'N'),
    ]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.shown).toEqual([{ kind: 'photo', id: 'p', assetId: 'logo' }])
    expect(f.played).toEqual([['m', false]])
    expect(f.selected).toBe('n')
    expect(f.done).toEqual(expect.arrayContaining(['g', 'p']))
  })

  it('Tocar juntas só com a Foto, e o motor recusando a música: a foto entrou, então anda', () => {
    f.accept = false
    f.list = [step('g', { kind: 'group', count: 2 }), step('p', { kind: 'photo', assetId: 'logo' }), music('m', 'M'), music('n', 'N')]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.shown).toHaveLength(1)
    expect(f.selected).toBe('n')
  })
})
