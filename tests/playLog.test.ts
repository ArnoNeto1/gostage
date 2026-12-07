import { describe, expect, it, vi } from 'vitest'
import { PREVIEW_PREFIX } from '../src/audio/decisions'
import { createPlayLogger, type PlayLogDeps, type PlayLogEntry } from '../src/app/playLog'

// Relógio e agendador falsos: o teste dirige o tempo e as fotos do motor à mão.
function setup(over: Partial<PlayLogDeps> = {}) {
  let t = 1_000_000
  const timers: { id: number; at: number; fn: () => void }[] = []
  let nextTimer = 1
  const entries: PlayLogEntry[] = []
  const updates: { projectId: string; id: string; playedMs: number }[] = []
  let live = false
  const cues: Record<string, { title: string; authors: string; regionSec: number | null; assetId?: string | null }> = {
    a: { title: 'Ave Maria', authors: 'Schubert', regionSec: 200, assetId: 'A1' },
  }
  const deps: PlayLogDeps = {
    now: () => t,
    setTimer: (fn, ms) => {
      const timer = { id: nextTimer++, at: t + ms, fn }
      timers.push(timer)
      return timer.id
    },
    clearTimer: (h) => {
      const i = timers.findIndex((x) => x.id === h)
      if (i >= 0) timers.splice(i, 1)
    },
    projectId: () => 'p1',
    isLive: () => live,
    describeCue: (id) => cues[id] ?? null,
    sink: {
      append: (_p, entry) => void entries.push(entry),
      update: (projectId, id, playedMs) => void updates.push({ projectId, id, playedMs }),
    },
    ...over,
  }
  const logger = createPlayLogger(deps)
  const advance = (ms: number): void => {
    const end = t + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      timers.shift()
      t = Math.max(t, next.at)
      next.fn()
    }
    t = end
  }
  const ch = (status: string, id = 'c1', cueId = 'a', name = 'Faixa') => ({ id, cueId, name, status })
  const snap = (...channels: ReturnType<typeof ch>[]) => logger.observe({ channels: channels as never })
  return { logger, advance, entries, updates, ch, snap, cues, setLive: (v: boolean) => (live = v), timers, jump: (ms: number) => void (t += ms) }
}

describe('registro do que tocou', () => {
  it('abaixo de 10 s não entra', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(9_000)
    s.snap(s.ch('stopping'))
    s.advance(500)
    s.snap()
    expect(s.entries).toEqual([])
    expect(s.timers).toEqual([])
  })

  it('parada aos 2 s não entra', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(2_000)
    s.snap()
    s.advance(20_000)
    expect(s.entries).toEqual([])
  })

  it('cria a linha aos 10 s, antes do fim, com a foto do título e autores', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(9_999)
    expect(s.entries).toHaveLength(0)
    s.advance(1)
    expect(s.entries).toHaveLength(1)
    expect(s.entries[0]).toMatchObject({
      kind: 'cue',
      refId: 'a',
      title: 'Ave Maria',
      authors: 'Schubert',
      playedMs: 10_000,
      live: false,
    })
    expect(new Date(s.entries[0].at).getTime()).toBe(1_000_000)
    expect(s.updates).toEqual([])
  })

  it('atualiza a duração no fim', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(10_000)
    s.advance(25_000)
    s.snap()
    expect(s.updates).toEqual([{ projectId: 'p1', id: s.entries[0].id, playedMs: 35_000 }])
    expect(s.entries).toHaveLength(1)
  })

  it('a pausa não conta: 10 s partidos por uma pausa longa contam uma vez, na hora certa', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(6_000)
    s.snap(s.ch('paused'))
    s.advance(60_000)
    expect(s.entries).toHaveLength(0)
    s.snap(s.ch('playing'))
    s.advance(3_999)
    expect(s.entries).toHaveLength(0)
    s.advance(1)
    expect(s.entries).toHaveLength(1)
    expect(s.entries[0].playedMs).toBe(10_000)
    s.advance(5_000)
    s.snap()
    expect(s.updates[0].playedMs).toBe(15_000)
  })

  it('carregando não conta; fading e stopping contam', () => {
    const s = setup()
    s.snap(s.ch('loading'))
    s.advance(30_000)
    expect(s.entries).toHaveLength(0)
    s.snap(s.ch('fading'))
    s.advance(5_000)
    s.snap(s.ch('stopping'))
    s.advance(5_000)
    expect(s.entries).toHaveLength(1)
  })

  it('jingle de 4 s tocado até o fim entra', () => {
    const s = setup()
    s.cues.j = { title: 'Jingle', authors: '', regionSec: 4 }
    s.snap(s.ch('playing', 'j1', 'j'))
    s.advance(4_000)
    s.snap()
    expect(s.entries).toHaveLength(1)
    expect(s.entries[0].title).toBe('Jingle')
  })

  it('jingle curto parado logo no começo não entra', () => {
    const s = setup()
    s.cues.j = { title: 'Jingle', authors: '', regionSec: 4 }
    s.snap(s.ch('playing', 'j1', 'j'))
    s.advance(1_000)
    s.snap()
    expect(s.entries).toHaveLength(0)
  })

  it('duas execuções da mesma faixa são duas linhas, em ordem', () => {
    const s = setup()
    s.snap(s.ch('playing', 'c1'))
    s.advance(12_000)
    s.snap()
    s.snap(s.ch('playing', 'c2'))
    s.advance(11_000)
    s.snap()
    expect(s.entries).toHaveLength(2)
    expect(s.entries[0].id).not.toBe(s.entries[1].id)
    expect(s.entries[0].at < s.entries[1].at).toBe(true)
  })

  it('o mesmo canal visto de novo não duplica a linha (loop longo = uma execução)', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(12_000)
    s.snap(s.ch('playing'))
    s.advance(120_000)
    s.snap(s.ch('playing'))
    s.snap()
    expect(s.entries).toHaveLength(1)
  })

  it('prévia do fone nunca conta', () => {
    const s = setup()
    s.snap(s.ch('playing', 'pv', PREVIEW_PREFIX + 'x'))
    s.advance(60_000)
    s.snap()
    expect(s.entries).toEqual([])
  })

  it('sem título usa o nome da faixa; os autores vêm aparados', () => {
    const s = setup()
    s.cues.n = { title: '   ', authors: ' X ', regionSec: 100 }
    s.snap(s.ch('playing', 'n1', 'n', 'Entrada da noiva'))
    s.advance(10_000)
    expect(s.entries[0].title).toBe('Entrada da noiva')
    expect(s.entries[0].authors).toBe('X')
  })

  it('a foto é do momento da criação: ao vivo vale o modo daquela hora', () => {
    const s = setup()
    s.setLive(true)
    s.snap(s.ch('playing'))
    s.advance(10_000)
    s.setLive(false)
    expect(s.entries[0].live).toBe(true)
  })

  it('sem evento aberto, nada é registrado', () => {
    const s = setup({ projectId: () => null })
    s.snap(s.ch('playing'))
    s.advance(20_000)
    expect(s.entries).toEqual([])
  })

  it('efeito com chave ligada vira uma linha na hora; sem chave, nada', () => {
    const s = setup()
    s.setLive(true)
    s.logger.padPlayed({ id: 'pd', name: 'Aplausos', assetId: null, songTitle: '', songAuthors: '', ecad: false })
    expect(s.entries).toEqual([])
    s.logger.padPlayed({ id: 'pd', name: 'Aplausos', assetId: null, songTitle: ' Hino ', songAuthors: 'Fulano', ecad: true })
    expect(s.entries).toHaveLength(1)
    expect(s.entries[0]).toMatchObject({ kind: 'pad', refId: 'pd', title: 'Hino', authors: 'Fulano', playedMs: 0, live: true })
    s.logger.padPlayed({ id: 'pd', name: 'Aplausos', assetId: null, songTitle: '', songAuthors: '', ecad: true })
    expect(s.entries[1].title).toBe('Aplausos')
  })

  it('a linha guarda o áudio de quando tocou (faixa e efeito)', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(10_000)
    s.logger.padPlayed({ id: 'pd', name: 'Hino', assetId: 'P1', songTitle: '', songAuthors: '', ecad: true })
    s.logger.padPlayed({ id: 'pe', name: 'Sem áudio', assetId: null, songTitle: '', songAuthors: '', ecad: true })
    expect(s.entries.map((e) => e.assetId)).toEqual(['A1', 'P1', null])
  })

  it('relógio voltando no meio da música: a duração nunca fica negativa', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.advance(12_000)
    s.jump(-30_000)
    s.snap()
    expect(s.updates).toHaveLength(1)
    expect(s.updates[0].playedMs).toBe(0)
    const early = setup()
    early.snap(early.ch('playing'))
    early.advance(3_000)
    early.jump(-60_000)
    early.snap(early.ch('paused'))
    early.jump(60_000)
    early.snap(early.ch('playing'))
    early.advance(10_000)
    expect(early.entries[0].playedMs).toBeGreaterThanOrEqual(0)
  })

  it('falha dentro do temporizador não escapa (o registro nunca derruba o som)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = setup({
      sink: {
        append: () => {
          throw new Error('disco cheio')
        },
        update: () => {},
      },
    })
    s.snap(s.ch('playing'))
    expect(() => s.advance(10_000)).not.toThrow()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('dispose cancela os temporizadores', () => {
    const s = setup()
    s.snap(s.ch('playing'))
    s.logger.dispose()
    s.advance(20_000)
    expect(s.entries).toEqual([])
  })
})
