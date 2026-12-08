import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StepRunner, type StepDeps } from '../src/app/stepRunner'
import type { PendingWaitView } from '../src/store/stepStore'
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
  autoFired: number
  /** O que o `autoFire` responde: `false` = a de baixo não tocou (trava). */
  autoFireOk: boolean
  view: PendingWaitView | null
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
    autoFired: 0,
    autoFireOk: true,
    view: null,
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
    autoFire: () => {
      f.autoFired++
      f.log.push('autoFire')
      return f.autoFireOk
    },
    publish: (view) => {
      f.view = view
    },
  }
  return f
}

let f: Fake
let runner: StepRunner

beforeEach(() => {
  f = fake()
  runner = new StepRunner(f)
  // Como no app: a troca de seleção chega ao runner (pelo store) na hora.
  f.select = (id) => {
    f.selected = id
    runner.selectionChanged(id)
  }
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

  it('Tocar juntas sem linhas: aviso e a seleção anda uma linha (a Esperar logo abaixo roda sozinha)', () => {
    f.list = [step('g', { kind: 'group', count: 2 }), step('w', { kind: 'wait', seconds: 5, from: 'end' }), music('a', 'A')]
    expect(runner.fireLine(0)).toBe(false)
    expect(f.notices).toEqual([['warning', 'Tocar juntas sem linhas abaixo: nada tocou', 'g']])
    expect(f.played).toEqual([])
    expect(f.selected).toBe('a')
    expect(f.view).toMatchObject({ waitIds: ['w'], targetId: 'a', phase: 'count' })
    runner.dispose()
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


describe('Esperar', () => {
  const wait = (id: string, seconds: number, from: 'end' | 'start' = 'end'): Cue => step(id, { kind: 'wait', seconds, from })
  const ended = (channelId: string, cut = false): void => {
    f.live = f.live.filter((ch) => ch.id !== channelId)
    runner.channelEnded(channelId, cut)
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    f.now = () => performance.now()
    // O disparo que tocou fica vivo até acabar (como no motor).
    const play = f.playMusic
    f.playMusic = (cue, overlap) => {
      const id = play(cue, overlap)
      if (id !== null) f.live.push(channel(id, cue.id, 'playing'))
      return id
    }
  })

  afterEach(() => {
    runner.dispose()
    vi.useRealTimers()
  })

  it('Esperar do fim: conta quando o disparo de cima acaba sozinho; toca a de baixo em 5 s', () => {
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    f.selected = 'a'
    expect(runner.fireLine(0)).toBe(true)
    vi.advanceTimersByTime(60_000) // a de cima ainda toca: nada conta
    expect(f.autoFired).toBe(0)
    ended('ch-a')
    vi.advanceTimersByTime(4999)
    expect(f.autoFired).toBe(0)
    vi.advanceTimersByTime(1)
    expect(f.autoFired).toBe(1)
    expect(f.done).toContain('w')
    expect(f.view).toBeNull()
  })

  it('seleção pula a Esperar; o painel mostra a fase end e depois count, com fireAt', () => {
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    runner.fireLine(0)
    expect(f.selected).toBe('b')
    expect(f.view).toEqual({ waitIds: ['w'], targetId: 'b', phase: 'end', fireAt: null, seconds: 5, aboveName: 'A' })
    vi.advanceTimersByTime(1000)
    ended('ch-a')
    expect(f.view).toEqual({ waitIds: ['w'], targetId: 'b', phase: 'count', fireAt: performance.now() + 5000, seconds: 5, aboveName: 'A' })
  })

  it('parar na mão (cut) cancela: nada toca e a seleção fica no alvo', () => {
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    runner.fireLine(0)
    runner.channelEnded('outro', true) // um corte de quem a espera não depende não muda nada
    expect(f.view).not.toBeNull()
    ended('ch-a', true)
    expect(f.view).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
    expect(f.selected).toBe('b')
  })

  it('Esperar do começo: cortar a de cima durante a contagem cancela; nada toca e a seleção fica', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B')]
    runner.fireLine(0)
    vi.advanceTimersByTime(2000)
    expect(f.view).toMatchObject({ phase: 'count' })
    ended('ch-a', true)
    expect(f.view).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
    expect(f.selected).toBe('b')
    expect(f.done).not.toContain('w')
  })

  it('a de baixo não tocou (trava): as Esperar não ficam Feitas', () => {
    f.list = [music('a', 'A'), wait('w1', 5, 'start'), wait('w2', 2), music('b', 'B')]
    f.autoFireOk = false
    runner.fireLine(0)
    vi.advanceTimersByTime(7000)
    expect(f.autoFired).toBe(1)
    expect(f.done).not.toContain('w1')
    expect(f.done).not.toContain('w2')
    expect(f.view).toBeNull()
  })

  it('Esperar do começo: conta do disparo, mesmo com a de cima tocando', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B')]
    runner.fireLine(0)
    expect(f.view).toMatchObject({ phase: 'count', fireAt: performance.now() + 5000 })
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(1)
    expect(f.live.map((ch) => ch.id)).toEqual(['ch-a'])
  })

  it('linha de cima sem áudio (ou grupo sem nada que tocou): conta na hora', () => {
    f.list = [createCue({ id: 's', name: 'Sem', assetId: null }), wait('w', 5), music('b', 'B')]
    runner.fireLine(0)
    expect(f.view).toMatchObject({ phase: 'count', targetId: 'b' })
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(1)

    f.list = [
      step('g', { kind: 'group', count: 2 }),
      createCue({ id: 's1', name: 'S1', assetId: null }),
      createCue({ id: 's2', name: 'S2', assetId: null }),
      wait('w2', 3),
      music('c', 'C'),
    ]
    runner.fireLine(0)
    expect(f.selected).toBe('c')
    expect(f.view).toMatchObject({ phase: 'count', targetId: 'c' })
    vi.advanceTimersByTime(3000)
    expect(f.autoFired).toBe(2)
  })

  it('Volume em cima: conta depois do tempo do Volume (3 s + 5 s)', () => {
    f.list = [step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }), wait('w', 5), music('m', 'M')]
    runner.fireLine(0)
    vi.advanceTimersByTime(2999)
    expect(f.view).toMatchObject({ phase: 'end', fireAt: null })
    vi.advanceTimersByTime(1)
    expect(f.view).toMatchObject({ phase: 'count', fireAt: performance.now() + 5000 })
    vi.advanceTimersByTime(4999)
    expect(f.autoFired).toBe(0)
    vi.advanceTimersByTime(1)
    expect(f.autoFired).toBe(1)
  })

  it('Tocar juntas em cima: espera todas as músicas do grupo e o Volume do grupo', () => {
    f.list = [
      step('g', { kind: 'group', count: 3 }),
      music('a', 'A'),
      step('v', { kind: 'volume', target: null, level: 0.5, seconds: 2, stopAtZero: true }),
      music('b', 'B'),
      wait('w', 5),
      music('z', 'Z'),
    ]
    runner.fireLine(0)
    expect(f.selected).toBe('z')
    expect(f.view).toMatchObject({ phase: 'end', aboveName: 'g' })
    vi.advanceTimersByTime(1000)
    ended('ch-a')
    vi.advanceTimersByTime(5000) // o Volume acabou, mas B ainda toca
    expect(f.view).toMatchObject({ phase: 'end' })
    ended('ch-b')
    expect(f.view).toMatchObject({ phase: 'count' })
    vi.advanceTimersByTime(4999)
    expect(f.autoFired).toBe(0)
    vi.advanceTimersByTime(1)
    expect(f.autoFired).toBe(1)
  })

  it('Tocar juntas em cima: as músicas acabam antes do Volume; conta quando o Volume termina', () => {
    f.list = [
      step('g', { kind: 'group', count: 2 }),
      music('a', 'A'),
      step('v', { kind: 'volume', target: null, level: 0.5, seconds: 4, stopAtZero: true }),
      wait('w', 5),
      music('z', 'Z'),
    ]
    runner.fireLine(0)
    vi.advanceTimersByTime(1000)
    ended('ch-a')
    expect(f.view).toMatchObject({ phase: 'end' })
    vi.advanceTimersByTime(3000)
    expect(f.view).toMatchObject({ phase: 'count' })
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(1)
  })

  it('Esperas seguidas somam (5 s + 2 s = 7 s) e a seleção pula as duas', () => {
    f.list = [music('a', 'A'), wait('w1', 5, 'start'), wait('w2', 2), music('b', 'B')]
    runner.fireLine(0)
    expect(f.selected).toBe('b')
    expect(f.view).toMatchObject({ waitIds: ['w1', 'w2'], targetId: 'b', seconds: 7, phase: 'count' })
    vi.advanceTimersByTime(6999)
    expect(f.autoFired).toBe(0)
    vi.advanceTimersByTime(1)
    expect(f.autoFired).toBe(1)
    expect(f.done).toEqual(expect.arrayContaining(['w1', 'w2']))
  })

  it('Esperar na última linha: a seleção vai a null e nada fica pendente', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start')]
    runner.fireLine(0)
    expect(f.selected).toBeNull()
    expect(f.view).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('TOCAR na própria Esperar: conta já e toca a de baixo no fim', () => {
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    f.selected = 'w'
    runner.fireLine(1)
    expect(f.selected).toBe('b')
    expect(f.view).toMatchObject({ waitIds: ['w'], targetId: 'b', phase: 'count', aboveName: 'A' })
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(1)
  })

  it('outra seleção, cancel() e troca de evento cancelam; o timer não dispara depois', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B'), music('c', 'C')]
    runner.fireLine(0)
    f.select('b') // a mesma: segue
    expect(f.view).not.toBeNull()
    f.select('c')
    expect(f.view).toBeNull()
    expect(f.selected).toBe('c')

    runner.fireLine(0)
    expect(f.view).not.toBeNull()
    runner.cancel() // o Cancelar, e a troca de evento (o controlador chama o mesmo)
    expect(f.view).toBeNull()
    expect(f.selected).toBe('b')
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('TOCAR adianta: tocar o alvo durante a espera acaba com ela', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B'), music('c', 'C')]
    runner.fireLine(0)
    vi.advanceTimersByTime(2000)
    runner.fireLine(2)
    expect(f.view).toBeNull()
    expect(f.selected).toBe('c')
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('alvo movido com a espera contando: no fim não toca nada', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B'), music('c', 'C')]
    runner.fireLine(0)
    f.list = [f.list[0], f.list[1], f.list[3], f.list[2]] // a seleção segue em B, mas B saiu de baixo da Esperar
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(0)
    expect(f.view).toBeNull()
    expect(f.done).not.toContain('w')
  })
})
