import { describe, expect, it } from 'vitest'
import { AlignedEntry } from '../src/audio/alignedEntry'
import { BEAT, FakeChannel, noCommit } from './support/fakeEntryChannel'

// A entrada alinhada no compromisso (as rampas agendadas): até ele a troca é só pendente, e o operador a
// desfaz. Se a que sai some sozinha antes dele, B entra já, e esse é o compromisso. Os outros casos:
// tests/alignedEntry.test.ts.

describe('AlignedEntry: o compromisso (até ele, a troca é só pendente)', () => {
  it('é o passo que agenda as rampas: onCommit uma vez, com as duas já agendadas, e committed vira true', () => {
    const a = new FakeChannel({ position: 39.9375 })
    const b = new FakeChannel({ position: 5.9375, openAt: 4 })
    const seen: Array<{ committed: boolean; ramps: number }> = []
    const entry: AlignedEntry = new AlignedEntry(a, b, BEAT, () =>
      seen.push({ committed: entry.committed, ramps: a.fades.length + b.entries.length }),
    )
    expect(entry.tick(1300)).toBe(false)
    expect(seen).toEqual([]) // faltam 62,5 ms: ainda pendente
    expect(entry.committed).toBe(false)
    a.position = 39.96875
    b.position = 5.96875
    expect(entry.tick(1300)).toBe(false)
    expect(seen).toEqual([{ committed: true, ramps: 2 }])
    expect(entry.committed).toBe(true)
    a.position = 39.98875
    b.position = 5.98875
    entry.tick(1300.02)
    expect(seen).toHaveLength(1)
  })

  it('A já passou do ponto (o vigia chegou tarde): o compromisso é já, também uma vez', () => {
    let commits = 0
    const a = new FakeChannel({ position: 41.5 })
    const b = new FakeChannel({ position: 4.5, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, () => commits++)
    expect(entry.tick(1400)).toBe(true) // agenda na hora e acaba (1 s depois do ponto)
    expect(b.entries).toEqual([{ at: 1400, duration: 3 }])
    expect(commits).toBe(1)
    expect(entry.committed).toBe(true)
    entry.tick(1400.02)
    expect(commits).toBe(1)
  })

  it('abort() no pré-rolo: B para sem soar, A volta a poder emendar, velocidade 1; depois não mexe em mais nada', () => {
    let commits = 0
    const a = new FakeChannel({ position: 38.5 })
    const b = new FakeChannel({ position: 4.55, openAt: 4 }) // 50 ms adiantada
    const entry = new AlignedEntry(a, b, BEAT, () => commits++)
    expect(entry.tick(1500)).toBe(false)
    expect(b.rate).toBe(0.9)
    entry.abort()
    expect([b.stops, a.rearms, b.rate]).toEqual([1, 1, 1])
    entry.abort()
    a.position = 39.96875
    expect(entry.tick(1500.02)).toBe(true)
    expect([b.stops, a.rearms]).toEqual([1, 1])
    expect(a.fades).toEqual([])
    expect(b.entries).toEqual([])
    expect(commits).toBe(0)
  })

  it('abort() depois do compromisso não faz nada: B segue subindo e alinhando', () => {
    const a = new FakeChannel({ position: 39.96875 })
    const b = new FakeChannel({ position: 5.96875, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(1600)).toBe(false)
    expect(entry.committed).toBe(true)
    entry.abort()
    expect([b.stops, a.rearms]).toEqual([0, 0])
    expect(entry.tick(1600.02)).toBe(false) // ainda alinhando
    expect(b.entries).toHaveLength(1)
  })

  it('B com erro antes do compromisso: acaba sem rearmar A (senão o aviso refaria B a cada passo)', () => {
    let commits = 0
    const a = new FakeChannel({ position: 38.5 })
    const b = new FakeChannel({ position: 4.55, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, () => commits++)
    expect(entry.tick(1700)).toBe(false)
    b.status = 'error'
    expect(entry.tick(1700.02)).toBe(true)
    expect([b.stops, a.rearms, b.rate]).toEqual([0, 0, 1])
    entry.abort() // acabada: nem o abort rearma A
    expect(a.rearms).toBe(0)
    expect(commits).toBe(0)
  })
})

describe('AlignedEntry: A some sozinha antes do compromisso (o resgate, como na 0.7.0)', () => {
  it.each([
    ['acabou', 'ended'],
    ['falhou', 'error'],
  ] as const)('A %s sozinha no pré-rolo: B entra já, com a troca do plano, e esse é o compromisso', (_, status) => {
    let commits = 0
    const a = new FakeChannel({ position: 38.5 })
    const b = new FakeChannel({ position: 4.55, openAt: 4 }) // 50 ms adiantada
    const entry = new AlignedEntry(a, b, BEAT, () => commits++)
    expect(entry.tick(500)).toBe(false)
    expect(b.rate).toBe(0.9)
    a.status = status
    expect(entry.tick(500.02)).toBe(true)
    expect(b.entries).toEqual([{ at: 500.02, duration: 3 }])
    expect([commits, entry.committed]).toEqual([1, true])
    expect([b.stops, a.rearms, b.rate]).toEqual([0, 0, 1])
    expect(a.fades).toEqual([])
    entry.abort() // já confirmada: nada
    expect([b.stops, a.rearms, commits]).toEqual([0, 0, 1])
  })

  it('A acabou sozinha antes de B começar: B começa e entra já (o compromisso)', () => {
    let commits = 0
    const a = new FakeChannel({ position: 38, status: 'ended' })
    const b = new FakeChannel({ status: 'loading', started: false, position: 0, openAt: 0 })
    const entry = new AlignedEntry(a, b, { ...BEAT, startAt: 0.5 }, () => commits++)
    expect(entry.tick(600)).toBe(true)
    expect(b.starts).toBe(1)
    expect(b.entries).toEqual([{ at: 600, duration: 3 }])
    expect(commits).toBe(1)
  })
})

describe('AlignedEntry: B com Repetir trecho dá uma volta durante o alinhamento', () => {
  it('depois do compromisso: a entrada acaba sem empurrar o salto (o salto é da música, não erro de alinhamento)', () => {
    const a = new FakeChannel({ position: 39.97 })
    const b = new FakeChannel({ position: 5.97, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(100)).toBe(false)
    expect(entry.committed).toBe(true)
    a.position = 40.3
    b.position = 2.3 // a volta do trecho levou B 4 s para trás
    b.vampTurns = 1
    expect(entry.tick(100.33)).toBe(true)
    expect(b.rates).toEqual([])
    expect(b.seeks).toEqual([])
  })

  it('com o andamento igualado (1,05): a velocidade de B volta a 1 aos poucos, sem empurrão', () => {
    const a = new FakeChannel({ position: 39.97 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 3.9, openAt: 3.9 })
    const entry = new AlignedEntry(a, b, { ...BEAT, rate: 1.05 }, noCommit)
    expect(entry.tick(300)).toBe(false) // B começa na base, e o compromisso
    expect([entry.committed, b.rate]).toEqual([true, 1.05])
    b.status = 'playing'
    b.position = 2
    b.vampTurns = 1
    a.position = 40.2
    expect(entry.tick(300.25)).toBe(false) // a volta a 1 começa
    expect(b.rate).toBe(1.05)
    expect(entry.tick(304.25)).toBe(false)
    expect(b.rate).toBeCloseTo(1.025, 12)
    expect(entry.tick(308.25)).toBe(true)
    expect(b.rates).toHaveLength(3) // a base, o meio da volta e 1: nunca 1,155 nem 0,945
    expect(b.rates.every((rate) => rate >= 1 && rate <= 1.05)).toBe(true)
  })
})
