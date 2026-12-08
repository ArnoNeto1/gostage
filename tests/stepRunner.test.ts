import { beforeEach, describe, expect, it } from 'vitest'
import { StepRunner, type StepDeps } from '../src/app/stepRunner'
import type { ChannelInfo, ChannelStatus } from '../src/audio/types'
import { createCue } from '../src/domain/defaults'
import type { Cue, CueStep } from '../src/domain/types'

// O runner sem motor nem stores: dublês gravam as chamadas e o relógio é manual.

const step = (id: string, s: CueStep): Cue => createCue({ id, name: id, step: s, assetId: null })
const music = (id: string, name: string, extra: Partial<Cue> = {}): Cue => createCue({ id, name, assetId: 'x', ...extra })
const channel = (id: string, cueId: string, status: ChannelStatus): ChannelInfo => ({
  id, cueId, name: cueId, status, loop: false, volume: 1, startedAt: 0, vamp: 'off', lowered: null,
})

interface Fake extends StepDeps {
  list: Cue[]
  selected: string | null
  live: ChannelInfo[]
  clock: number
  accept: boolean
  played: Array<[string, boolean]>
  leveled: Array<[string, number, number, boolean]>
  notices: Array<[string, string, string | undefined]>
  done: string[]
  log: string[]
}

function fake(): Fake {
  const f: Fake = {
    list: [],
    selected: null,
    live: [],
    clock: 1000,
    accept: true,
    played: [],
    leveled: [],
    notices: [],
    done: [],
    log: [],
    cues: () => f.list,
    selectedId: () => f.selected,
    select: (id) => {
      f.selected = id
    },
    playMusic: (cue, overlap) => {
      if (!f.accept) return null
      f.played.push([cue.id, overlap])
      f.log.push(`play ${cue.id}`)
      return `ch-${cue.id}`
    },
    liveChannels: () => f.live,
    levelChannel: (id, level, seconds, stopAtZero) => {
      f.leveled.push([id, level, seconds, stopAtZero])
      f.log.push(`level ${id}`)
    },
    notice: (level, message, refId) => {
      f.notices.push([level, message, refId])
    },
    markDone: (ids) => {
      f.done.push(...ids)
    },
    now: () => f.clock,
  }
  return f
}

let f: Fake
let runner: StepRunner

beforeEach(() => {
  f = fake()
  runner = new StepRunner(f)
})

describe('Volume', () => {
  it('Volume todas: 30% em 3 s nos disparos vivos; seleção anda; Feito', () => {
    f.list = [music('m', 'M'), step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }), music('n', 'N')]
    f.selected = 'v'
    f.live = [channel('a', 'm', 'playing'), channel('b', 'm', 'paused'), channel('c', 'n', 'stopping')]
    expect(runner.fireLine(1)).toBe(true)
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
    runner.fireLine(2)
    expect(f.leveled).toEqual([['a', 0, 2, false]])
    expect(f.selected).toBeNull()
  })

  it('Volume numa música que não toca: aviso "“Hino” não está tocando" e nada muda', () => {
    f.list = [music('h', 'Hino'), step('v', { kind: 'volume', target: 'h', level: 0.3, seconds: 3, stopAtZero: true })]
    f.live = [channel('a', 'h', 'ended')]
    runner.fireLine(1)
    expect(f.leveled).toEqual([])
    expect(f.notices).toEqual([['info', '"Hino" não está tocando', 'v']])
    expect(f.done).toEqual(['v'])
  })

  it('Volume com a música apagada: aviso e nenhum levelChannel', () => {
    f.list = [music('m', 'M'), step('v', { kind: 'volume', target: 'sumiu', level: 0.3, seconds: 3, stopAtZero: true })]
    f.live = [channel('a', 'm', 'playing')]
    runner.fireLine(1)
    expect(f.leveled).toEqual([])
    expect(f.notices).toEqual([['warning', 'O passo Volume não tem música: ela foi apagada do roteiro', 'v']])
    expect(f.done).toEqual(['v'])
  })
})

describe('Música', () => {
  it('toca com a transição dela e a seleção anda', () => {
    f.list = [music('a', 'A'), music('b', 'B')]
    expect(runner.fireLine(0)).toBe(true)
    expect(f.played).toEqual([['a', false]])
    expect(f.selected).toBe('b')
  })

  it('sem áudio: aviso e a seleção anda', () => {
    f.list = [createCue({ id: 'a', name: 'A', assetId: null }), music('b', 'B')]
    expect(runner.fireLine(0)).toBe(false)
    expect(f.notices).toEqual([['warning', '"A" não tem áudio e foi pulada', 'a']])
    expect(f.selected).toBe('b')
  })

  it('o motor recusou: a seleção não anda', () => {
    f.list = [music('a', 'A'), music('b', 'B')]
    f.selected = 'a'
    f.accept = false
    expect(runner.fireLine(0)).toBe(false)
    expect(f.selected).toBe('a')
  })
})

describe('Tocar juntas', () => {
  it('Tocar juntas: a 1ª música com a transição dela, as outras por cima; Volume no meio roda na ordem', () => {
    f.list = [
      step('g', { kind: 'group', count: 3 }),
      music('a', 'A', { transition: 'fadeOutOthers' }),
      step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }),
      music('b', 'B', { transition: 'crossfade' }),
      music('z', 'Z'),
    ]
    f.live = [channel('ch-a', 'a', 'playing')]
    expect(runner.fireLine(0)).toBe(true)
    expect(f.played).toEqual([
      ['a', false],
      ['b', true],
    ])
    expect(f.log).toEqual(['play a', 'level ch-a', 'play b'])
    expect(f.selected).toBe('z')
    expect(f.done).toEqual(expect.arrayContaining(['g', 'v']))
  })

  it('Tocar juntas com linha sem áudio: pula com aviso e toca as outras', () => {
    f.list = [
      step('g', { kind: 'group', count: 3 }),
      createCue({ id: 's', name: 'Sem', assetId: null }),
      music('a', 'A'),
      music('b', 'B'),
    ]
    runner.fireLine(0)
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
    expect(runner.fireLine(0)).toBe(false)
    expect(f.selected).toBe('g')
    expect(f.done).toEqual([])
  })

  it('motor recusou a 1ª música: a seguinte usa a transição dela', () => {
    f.list = [step('g', { kind: 'group', count: 3 }), music('a', 'A'), music('b', 'B'), music('c', 'C')]
    const play = f.playMusic
    f.playMusic = (cue, overlap) => (cue.id === 'a' ? null : play(cue, overlap))
    expect(runner.fireLine(0)).toBe(true)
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
    expect(runner.fireLine(0)).toBe(true)
    expect(f.selected).toBe('z')
    expect(f.done).toEqual(['v', 'g'])
  })

  it('Tocar juntas sem linhas: aviso e a seleção anda uma linha', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), step('w', { kind: 'wait', seconds: 5, from: 'end' }), music('a', 'A')]
    expect(runner.fireLine(0)).toBe(false)
    expect(f.notices).toEqual([['warning', 'Tocar juntas sem linhas abaixo: nada tocou', 'g']])
    expect(f.played).toEqual([])
    expect(f.selected).toBe('w')
  })

  it('runNow de grupo não mexe na seleção', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), music('a', 'A'), music('b', 'B'), music('c', 'C')]
    f.selected = 'c'
    runner.runNow('g')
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
    runner.runNow('v')
    runner.runNow('a')
    runner.runNow('w')
    expect(f.leveled).toEqual([['x', 0.5, 1, true]])
    expect(f.played).toEqual([])
    expect(f.selected).toBe('a')
  })
})

describe('Esperar (nesta tarefa)', () => {
  it('o TOCAR numa Esperar só anda a seleção', () => {
    f.list = [step('w', { kind: 'wait', seconds: 5, from: 'end' }), music('a', 'A')]
    expect(runner.fireLine(0)).toBe(false)
    expect(f.played).toEqual([])
    expect(f.selected).toBe('a')
  })

  it('advanceAfter leva a seleção para a linha de baixo (null no fim)', () => {
    f.list = [music('a', 'A'), music('b', 'B')]
    runner.advanceAfter(0, { channels: ['ch-a'], busyUntil: 0, name: 'A' })
    expect(f.selected).toBe('b')
    runner.advanceAfter(1, { channels: [], busyUntil: 0, name: 'B' })
    expect(f.selected).toBeNull()
  })
})
