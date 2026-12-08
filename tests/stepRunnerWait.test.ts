import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StepRunner } from '../src/app/stepRunner'
import { createCue } from '../src/domain/defaults'
import type { Cue } from '../src/domain/types'
import { channel, fake, L, music, step, type Fake } from './fakeStepDeps'

// O runner sem motor nem stores: a Esperar (contagem, cadeia, cancelamentos).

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
    expect(runner.fireLine(L, 0)).toBe(true)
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
    runner.fireLine(L, 0)
    expect(f.selected).toBe('b')
    expect(f.view).toEqual({ listId: L, waitIds: ['w'], targetId: 'b', phase: 'end', fireAt: null, seconds: 5, aboveName: 'A' })
    vi.advanceTimersByTime(1000)
    ended('ch-a')
    expect(f.view).toEqual({ listId: L, waitIds: ['w'], targetId: 'b', phase: 'count', fireAt: performance.now() + 5000, seconds: 5, aboveName: 'A' })
  })

  it('parar na mão (cut) cancela: nada toca e a seleção fica no alvo', () => {
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    runner.fireLine(L, 0)
    runner.channelEnded('outro', true) // um corte de quem a espera não depende não muda nada
    expect(f.view).not.toBeNull()
    expect(f.notices).toEqual([])
    ended('ch-a', true)
    expect(f.view).toBeNull()
    // Avisa: o corte pode ter vindo de outra aba (o TOCAR de outra lista com "Abaixar as anteriores").
    expect(f.notices).toEqual([['info', 'A espera foi cancelada: a música de cima foi parada', undefined]])
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
    expect(f.selected).toBe('b')
  })

  it('com várias listas, o aviso do corte cita a lista da espera', () => {
    f.listLabel = (listId) => (listId === L ? 'Festa' : undefined)
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    runner.fireLine(L, 0)
    ended('ch-a', true)
    expect(f.notices).toEqual([['info', 'A espera de «Festa» foi cancelada: a música de cima foi parada', undefined]])
  })

  it('Esperar do começo: cortar a de cima durante a contagem cancela; nada toca e a seleção fica', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B')]
    runner.fireLine(L, 0)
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
    runner.fireLine(L, 0)
    vi.advanceTimersByTime(7000)
    expect(f.autoFired).toBe(1)
    expect(f.done).not.toContain('w1')
    expect(f.done).not.toContain('w2')
    expect(f.view).toBeNull()
  })

  it('Esperar do começo: conta do disparo, mesmo com a de cima tocando', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B')]
    runner.fireLine(L, 0)
    expect(f.view).toMatchObject({ phase: 'count', fireAt: performance.now() + 5000 })
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(1)
    expect(f.live.map((ch) => ch.id)).toEqual(['ch-a'])
  })

  it('linha de cima sem áudio (ou grupo sem nada que tocou): conta na hora', () => {
    f.list = [createCue({ id: 's', name: 'Sem', assetId: null }), wait('w', 5), music('b', 'B')]
    runner.fireLine(L, 0)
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
    runner.fireLine(L, 0)
    expect(f.selected).toBe('c')
    expect(f.view).toMatchObject({ phase: 'count', targetId: 'c' })
    vi.advanceTimersByTime(3000)
    expect(f.autoFired).toBe(2)
  })

  it('Volume em cima: conta depois do tempo do Volume (3 s + 5 s)', () => {
    f.list = [step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true }), wait('w', 5), music('m', 'M')]
    runner.fireLine(L, 0)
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
    runner.fireLine(L, 0)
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
    runner.fireLine(L, 0)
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
    runner.fireLine(L, 0)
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
    runner.fireLine(L, 0)
    expect(f.selected).toBeNull()
    expect(f.view).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('TOCAR na própria Esperar: conta já e toca a de baixo no fim', () => {
    f.list = [music('a', 'A'), wait('w', 5), music('b', 'B')]
    f.selected = 'w'
    runner.fireLine(L, 1)
    expect(f.selected).toBe('b')
    expect(f.view).toMatchObject({ waitIds: ['w'], targetId: 'b', phase: 'count', aboveName: 'A' })
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(1)
  })

  it('TOCAR na própria Esperar da última linha: não faz nada (a seleção fica, nada pendente)', () => {
    f.list = [music('a', 'A'), wait('w', 5)]
    f.selected = 'w'
    expect(runner.fireLine(L, 1)).toBe(false)
    expect(f.selected).toBe('w')
    expect(f.view).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('outra seleção, cancel() e troca de evento cancelam; o timer não dispara depois', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B'), music('c', 'C')]
    runner.fireLine(L, 0)
    f.select(L, 'b') // a mesma: segue
    expect(f.view).not.toBeNull()
    f.select(L, 'c')
    expect(f.view).toBeNull()
    expect(f.selected).toBe('c')

    runner.fireLine(L, 0)
    expect(f.view).not.toBeNull()
    runner.cancel() // o Cancelar, e a troca de evento (o controlador chama o mesmo)
    expect(f.view).toBeNull()
    expect(f.selected).toBe('b')
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('TOCAR adianta: tocar o alvo durante a espera acaba com ela', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B'), music('c', 'C')]
    runner.fireLine(L, 0)
    vi.advanceTimersByTime(2000)
    runner.fireLine(L, 2)
    expect(f.view).toBeNull()
    expect(f.selected).toBe('c')
    vi.advanceTimersByTime(60_000)
    expect(f.autoFired).toBe(0)
  })

  it('alvo movido com a espera contando: no fim não toca nada', () => {
    f.list = [music('a', 'A'), wait('w', 5, 'start'), music('b', 'B'), music('c', 'C')]
    runner.fireLine(L, 0)
    f.list = [f.list[0], f.list[1], f.list[3], f.list[2]] // a seleção segue em B, mas B saiu de baixo da Esperar
    vi.advanceTimersByTime(5000)
    expect(f.autoFired).toBe(0)
    expect(f.view).toBeNull()
    expect(f.done).not.toContain('w')
  })

  describe('roteiro mudou com a espera pendente', () => {
    const NOTICE: [string, string, string | undefined] = ['info', 'A espera foi cancelada: o roteiro mudou', undefined]
    const arm = (): void => {
      f.list = [music('a', 'A'), wait('w1', 5, 'start'), wait('w2', 2), music('b', 'B'), music('c', 'C')]
      runner.fireLine(L, 0)
      expect(f.view).not.toBeNull()
    }
    const expectCancelled = (): void => {
      runner.cuesChanged()
      expect(f.view).toBeNull()
      expect(f.notices).toEqual([NOTICE])
      vi.advanceTimersByTime(60_000)
      expect(f.autoFired).toBe(0)
    }

    it('nada da cadeia mudou (outra linha editada ou movida abaixo): a espera segue', () => {
      arm()
      f.list = [f.list[0], f.list[1], f.list[2], f.list[3], { ...f.list[4], name: 'C2' }]
      runner.cuesChanged()
      expect(f.view).not.toBeNull()
      expect(f.notices).toEqual([])
      vi.advanceTimersByTime(7000)
      expect(f.autoFired).toBe(1)
    })

    it('uma Esperar da cadeia apagada: cancela com aviso', () => {
      arm()
      f.list = [f.list[0], f.list[1], f.list[3], f.list[4]]
      expectCancelled()
    })

    it('uma Esperar da cadeia movida: cancela com aviso', () => {
      arm()
      f.list = [f.list[0], f.list[2], f.list[1], f.list[3], f.list[4]]
      expectCancelled()
    })

    it('linha posta entre a cadeia e o alvo: cancela com aviso', () => {
      arm()
      f.list = [f.list[0], f.list[1], f.list[2], music('n', 'Nova'), f.list[3], f.list[4]]
      expectCancelled()
    })

    it('alvo movido: cancela com aviso', () => {
      arm()
      f.list = [f.list[0], f.list[1], f.list[2], f.list[4], f.list[3]]
      expectCancelled()
    })

    it('sem espera pendente: nada acontece', () => {
      f.list = [music('a', 'A')]
      runner.cuesChanged()
      expect(f.notices).toEqual([])
    })
  })
})
