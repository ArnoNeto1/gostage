import { beforeEach, describe, expect, it } from 'vitest'
import { StepRunner } from '../src/app/stepRunner'
import { createCue } from '../src/domain/defaults'
import { channel, fake, L, music, step, type Fake } from './fakeStepDeps'

// O runner sem motor nem stores: Volume, música e Tocar juntas. A Esperar fica em stepRunnerWait.test.ts.

let f: Fake
let runner: StepRunner

beforeEach(() => {
  f = fake()
  runner = new StepRunner(f)
  // Como no app: a troca de seleção chega ao runner (pelo store) na hora.
  f.select = (listId, id) => {
    f.selected = id
    runner.selectionChanged(listId, id)
  }
})

describe('Volume', () => {
  it('Volume todas: 30% em 3 s nos disparos vivos; seleção anda; Feito', () => {
    f.list = [music('m', 'M'), step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }), music('n', 'N')]
    f.selected = 'v'
    f.live = [channel('a', 'm', 'playing'), channel('b', 'm', 'paused'), channel('c', 'n', 'stopping')]
    expect(runner.fireLine(L, 1)).toBe(true)
    expect(f.leveled).toEqual([
      ['a', 0.3, 3, true],
      ['b', 0.3, 3, true],
    ])
    expect(f.selected).toBe('n')
    expect(f.done).toEqual(['v'])
    expect(f.notices).toEqual([])
  })

  it('Volume numa música: só os disparos vivos dela', () => {
    f.list = [music('h', 'Hino'), music('o', 'Outra'), step('v', { kind: 'volume', target: 'h', level: 0, seconds: 2, stopAtZero: false })]
    f.live = [channel('a', 'h', 'fading'), channel('b', 'o', 'playing'), channel('c', 'h', 'ended')]
    runner.fireLine(L, 2)
    expect(f.leveled).toEqual([['a', 0, 2, false]])
    expect(f.selected).toBeNull()
  })

  it('Volume numa música que não toca: aviso "“Hino” não está tocando" e nada muda', () => {
    f.list = [music('h', 'Hino'), step('v', { kind: 'volume', target: 'h', level: 0.3, seconds: 3, stopAtZero: true })]
    f.live = [channel('a', 'h', 'ended')]
    runner.fireLine(L, 1)
    expect(f.leveled).toEqual([])
    expect(f.notices).toEqual([['info', '"Hino" não está tocando', 'v']])
    expect(f.done).toEqual(['v'])
  })

  it('Volume com a música apagada: aviso e nenhum levelChannel', () => {
    f.list = [music('m', 'M'), step('v', { kind: 'volume', target: 'sumiu', level: 0.3, seconds: 3, stopAtZero: true })]
    f.live = [channel('a', 'm', 'playing')]
    runner.fireLine(L, 1)
    expect(f.leveled).toEqual([])
    expect(f.notices).toEqual([['warning', 'O passo Volume não tem música: ela foi apagada do roteiro', 'v']])
    // Não fez nada: não fica Feito.
    expect(f.done).toEqual([])
  })
})

describe('Música', () => {
  it('toca com a transição dela e a seleção anda', () => {
    f.list = [music('a', 'A'), music('b', 'B')]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.played).toEqual([['a', false]])
    expect(f.selected).toBe('b')
  })

  it('sem áudio: aviso e a seleção anda', () => {
    f.list = [createCue({ id: 'a', name: 'A', assetId: null }), music('b', 'B')]
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.notices).toEqual([['warning', '"A" não tem áudio e foi pulada', 'a']])
    expect(f.selected).toBe('b')
  })

  it('o motor recusou: a seleção não anda', () => {
    f.list = [music('a', 'A'), music('b', 'B')]
    f.selected = 'a'
    f.accept = false
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.selected).toBe('a')
  })
})

describe('Tocar juntas', () => {
  it('Tocar juntas: a 1ª música com a transição dela, as outras por cima; Volume todas no meio não pega o próprio grupo', () => {
    f.list = [
      step('g', { kind: 'group', count: 3 }),
      music('a', 'A', { transition: 'fadeOutOthers' }),
      step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }),
      music('b', 'B', { transition: 'crossfade' }),
      music('z', 'Z'),
    ]
    // O fundo que já tocava e a música que o próprio grupo acabou de abrir.
    f.live = [channel('fundo', 'x', 'playing'), channel('ch-a', 'a', 'loading')]
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.played).toEqual([
      ['a', false],
      ['b', true],
    ])
    expect(f.log).toEqual(['play a', 'level fundo', 'play b'])
    expect(f.selected).toBe('z')
    expect(f.done).toEqual(expect.arrayContaining(['g', 'v']))
  })

  it('Tocar juntas: Volume numa música do próprio grupo ainda vale para ela', () => {
    f.list = [
      step('g', { kind: 'group', count: 2 }),
      music('a', 'A'),
      step('v', { kind: 'volume', target: 'a', level: 0.3, seconds: 3, stopAtZero: true }),
    ]
    f.live = [channel('fundo', 'x', 'playing'), channel('ch-a', 'a', 'loading')]
    runner.fireLine(L, 0)
    expect(f.log).toEqual(['play a', 'level ch-a'])
  })

  it('Tocar juntas com linha sem áudio: pula com aviso e toca as outras', () => {
    f.list = [
      step('g', { kind: 'group', count: 3 }),
      createCue({ id: 's', name: 'Sem', assetId: null }),
      music('a', 'A'),
      music('b', 'B'),
    ]
    runner.fireLine(L, 0)
    expect(f.notices).toEqual([['warning', '"Sem" não tem áudio e foi pulada', 's']])
    expect(f.played).toEqual([
      ['a', false],
      ['b', true],
    ])
    expect(f.selected).toBeNull()
  })

  it('motor recusou todas as músicas do grupo: nada é Feito e a seleção não anda', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), music('a', 'A'), music('b', 'B'), music('z', 'Z')]
    f.selected = 'g'
    f.accept = false
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.selected).toBe('g')
    expect(f.done).toEqual([])
  })

  it('motor recusou a 1ª música: a seguinte usa a transição dela', () => {
    f.list = [step('g', { kind: 'group', count: 3 }), music('a', 'A'), music('b', 'B'), music('c', 'C')]
    const play = f.playMusic
    f.playMusic = (cue, overlap) => (cue.id === 'a' ? null : play(cue, overlap))
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.played).toEqual([
      ['b', false],
      ['c', true],
    ])
    expect(f.selected).toBeNull()
    expect(f.done).toEqual(['g'])
  })

  it('grupo com Volume e música recusada: o Volume rodou, então anda e é Feito', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }), music('a', 'A'), music('z', 'Z')]
    f.accept = false
    expect(runner.fireLine(L, 0)).toBe(true)
    expect(f.selected).toBe('z')
    expect(f.done).toEqual(['v', 'g'])
  })

  it('Tocar juntas sem linhas: aviso e a seleção anda uma linha (a Esperar logo abaixo roda sozinha)', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), step('w', { kind: 'wait', seconds: 5, from: 'end' }), music('a', 'A')]
    expect(runner.fireLine(L, 0)).toBe(false)
    expect(f.notices).toEqual([['warning', 'Tocar juntas sem linhas abaixo: nada tocou', 'g']])
    expect(f.played).toEqual([])
    expect(f.selected).toBe('a')
    expect(f.view).toMatchObject({ waitIds: ['w'], targetId: 'a', phase: 'count' })
    runner.dispose()
  })

  it('runNow de grupo não mexe na seleção', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), music('a', 'A'), music('b', 'B'), music('c', 'C')]
    f.selected = 'c'
    runner.runNow(L, 'g')
    expect(f.played).toEqual([
      ['a', false],
      ['b', true],
    ])
    expect(f.selected).toBe('c')
    expect(f.done).toEqual(['g'])
  })

  it('runNow de Volume executa sem mexer na seleção; de música ou Esperar não faz nada', () => {
    f.list = [music('a', 'A'), step('v', { kind: 'volume', target: null, level: 0.5, seconds: 1, stopAtZero: true }), step('w', { kind: 'wait', seconds: 5, from: 'end' })]
    f.selected = 'a'
    f.live = [channel('x', 'a', 'playing')]
    runner.runNow(L, 'v')
    runner.runNow(L, 'a')
    runner.runNow(L, 'w')
    expect(f.leveled).toEqual([['x', 0.5, 1, true]])
    expect(f.played).toEqual([])
    expect(f.selected).toBe('a')
  })
})

describe('fim da lista com "Recomeçar do início"', () => {
  it('a última linha tocou: a próxima volta à que o recomeçar dá (não fica no fim)', () => {
    f.restartId = () => 'a'
    f.list = [music('a', 'A'), music('b', 'B')]
    expect(runner.fireLine(L, 1)).toBe(true)
    expect(f.selected).toBe('a')
  })

  it('sem recomeçar (ou lista terminando numa Esperar), o fim continua sendo o fim', () => {
    f.list = [music('a', 'A'), music('b', 'B')]
    runner.fireLine(L, 1)
    expect(f.selected).toBeNull()
    f.restartId = () => 'a'
    f.list = [music('a', 'A'), music('b', 'B'), step('w', { kind: 'wait', seconds: 5, from: 'end' })]
    runner.fireLine(L, 1)
    expect(f.selected).toBeNull()
  })
})
