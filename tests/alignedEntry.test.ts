import { describe, expect, it } from 'vitest'
import { AlignedEntry, type EntryChannel } from '../src/audio/alignedEntry'
import { ALIGN_TOLERANCE } from '../src/audio/beatAlign'
import type { FollowPlan } from '../src/audio/followPlan'
import type { ChannelStatus } from '../src/audio/types'

/** Na batida: sai de A em 40 s, com troca de 3 s; B entra em 6 s e abre 2 s antes (em 4 s). */
const BEAT: FollowPlan = { kind: 'beat', exitAt: 40, crossfade: 3, startAt: 6, preroll: 2, nextCueId: 'b' }

interface Fade {
  duration: number
  kind: string
  curve: string
  at: number | undefined
}

/** A entrada sem ninguém ouvindo o compromisso. */
const noCommit = (): void => undefined

/** Canal de mentira: guarda tudo o que a entrada pediu a ele. */
class FakeChannel implements EntryChannel {
  status: ChannelStatus
  fadeKind: 'auto' | 'manual' | null = null
  seeking = false
  isStarted: boolean
  readonly openAt: number
  position: number | null
  rate = 1
  starts = 0
  stops = 0
  /** Quantas vezes a emenda foi rearmada (a troca pendente desfeita). */
  rearms = 0
  readonly seeks: number[] = []
  readonly rates: number[] = []
  readonly entries: Array<{ at: number; duration: number }> = []
  readonly fades: Fade[] = []

  constructor(init: { status?: ChannelStatus; position?: number | null; openAt?: number; started?: boolean } = {}) {
    this.status = init.status ?? 'playing'
    this.position = init.position === undefined ? 0 : init.position
    this.openAt = init.openAt ?? 0
    this.isStarted = init.started ?? true
  }

  get followable(): boolean {
    return this.status === 'playing' || (this.status === 'fading' && this.fadeKind === 'auto')
  }

  /** Quantas vezes a entrada mexeu na faixa (começar, buscar, subir, abaixar, parar ou rearmar a emenda). */
  get touched(): number {
    return this.starts + this.stops + this.rearms + this.seeks.length + this.entries.length + this.fades.length
  }

  readPosition(): number | null {
    return this.position
  }

  startHeld(): void {
    this.starts++
    this.isStarted = true
    this.status = 'loading'
  }

  seek(position: number): void {
    this.seeks.push(position)
    this.seeking = true
  }

  setRate(rate: number): void {
    this.rates.push(rate)
    this.rate = rate
  }

  enterAt(at: number, duration: number): void {
    this.entries.push({ at, duration })
  }

  fadeOut(duration: number, kind: 'manual', curve: 'equalPower', at?: number): void {
    this.fades.push({ duration, kind, curve, at })
    this.status = 'fading'
    this.fadeKind = kind
  }

  stop(): void {
    this.stops++
    this.status = 'stopping'
  }

  rearmFollow(): void {
    this.rearms++
  }
}

const STEP = 0.02

/**
 * Relógio na mão: cada passo (20 ms) anda A e, se ela já toca, B (na velocidade dela). O play() de B
 * resolve `playSteps` passos depois do primeiro passo carregando; a busca conclui `seekSteps` passos depois.
 */
function rig(plan: FollowPlan, a: FakeChannel, b: FakeChannel, timing: { playSteps?: number; seekSteps?: number } = {}) {
  const entry = new AlignedEntry(a, b, plan, noCommit)
  let now = 100
  let loading = 0
  let seeking = 0
  const step = (): boolean => {
    now += STEP
    if (a.position !== null && (a.status === 'playing' || a.status === 'fading')) a.position += STEP
    if (b.status === 'loading' && b.isStarted) {
      if (loading++ >= (timing.playSteps ?? 0)) b.status = 'playing'
    } else if (b.status === 'playing' && b.position !== null) {
      if (!b.seeking) b.position += STEP * b.rate
      else if (seeking++ >= (timing.seekSteps ?? 0)) {
        b.position = b.seeks[b.seeks.length - 1]
        b.seeking = false
        seeking = 0
      }
    }
    return entry.tick(now)
  }
  return {
    entry,
    /** Roda passos até a entrada acabar; devolve quantos foram. */
    untilDone(max = 500): number {
      for (let n = 1; n <= max; n++) if (step()) return n
      throw new Error('a entrada não acabou')
    },
    /** Defasagem de B (s): + adiantada, − atrasada. */
    error: (): number => (b.position ?? 0) - (plan.startAt + (a.position ?? 0) - plan.exitAt),
  }
}

describe('AlignedEntry: a próxima começa muda na hora dela', () => {
  it('startAt (0,5 s) menor que o pré-rolo (2 s): B abre no Trim In e só começa quando A chega a exitAt − 0,5 − 30 ms', () => {
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 0, openAt: 0 })
    const entry = new AlignedEntry(a, b, { ...BEAT, startAt: 0.5 }, noCommit)
    expect(entry.tick(100)).toBe(false)
    a.position = 39.46
    expect(entry.tick(101.46)).toBe(false)
    expect(b.starts).toBe(0)
    a.position = 39.48
    expect(entry.tick(101.48)).toBe(false)
    expect(b.starts).toBe(1)
    // Enquanto o play() não resolve: nada de busca, empurrão ou rampa.
    expect(b.touched).toBe(1)
    expect(b.rates).toEqual([])
    expect(a.fades).toEqual([])
  })

  it('o ponto de entrada 2 s depois da abertura (o pré-rolo inteiro): B começa já no primeiro passo', () => {
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 4, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(100)).toBe(false)
    expect(b.starts).toBe(1)
  })

  it('startAt 0,5 s: B começa 30 ms antes da hora, é empurrada até alinhar e a troca sai no ponto', () => {
    const plan = { ...BEAT, startAt: 0.5 }
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ status: 'loading', started: false, position: 0, openAt: 0 })
    const run = rig(plan, a, b, { playSteps: 1 })
    run.untilDone()
    expect(b.starts).toBe(1)
    expect(b.seeks).toEqual([])
    expect(b.rates).toEqual([1.1, 1]) // o play() resolveu atrasado: B atrás, empurrada a 1,1
    expect(Math.abs(run.error())).toBeLessThanOrEqual(ALIGN_TOLERANCE)
    expect(a.fades).toHaveLength(1)
    expect(b.entries).toHaveLength(1)
    expect(a.fades[0].at).toBe(b.entries[0].at)
  })
})

describe('AlignedEntry: a troca no relógio do áudio', () => {
  it('agenda a descida de A e a subida de B no mesmo t0, calculado pela posição de A, e uma vez só', () => {
    const a = new FakeChannel({ position: 39.9375 })
    const b = new FakeChannel({ position: 5.9375, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(200)).toBe(false)
    expect(a.fades).toEqual([]) // faltam 62,5 ms: ainda não
    a.position = 39.96875
    b.position = 5.96875
    expect(entry.tick(200)).toBe(false)
    expect(a.fades).toEqual([{ duration: 3, kind: 'manual', curve: 'equalPower', at: 200.03125 }])
    expect(b.entries).toEqual([{ at: 200.03125, duration: 3 }])
    a.position = 39.98875
    b.position = 5.98875
    expect(entry.tick(200.02)).toBe(false)
    expect(a.fades).toHaveLength(1)
    expect(b.entries).toHaveLength(1)
  })

  it('o vigia chegou já depois do ponto: t0 é agora', () => {
    const a = new FakeChannel({ position: 40.25 })
    const b = new FakeChannel({ position: 6.25, openAt: 4 })
    new AlignedEntry(a, b, BEAT, noCommit).tick(250)
    expect(a.fades[0].at).toBe(250)
    expect(b.entries).toEqual([{ at: 250, duration: 3 }])
  })

  it('longe: busca; depois empurra; alinhada, volta a 1; acaba logo depois do ponto, com a troca agendada', () => {
    const a = new FakeChannel({ position: 38 })
    const b = new FakeChannel({ position: 3.7, openAt: 4 }) // 0,3 s atrasada
    const run = rig(BEAT, a, b, { seekSteps: 1 })
    run.untilDone()
    expect(b.seeks).toHaveLength(1)
    expect(b.rates).toEqual([0.9, 1]) // a busca mira 60 ms à frente e leva 40 ms: B um pouco adiantada
    expect(Math.abs(run.error())).toBeLessThanOrEqual(ALIGN_TOLERANCE)
    expect(a.fades).toHaveLength(1)
    expect(b.entries).toHaveLength(1)
    expect(a.position).toBeGreaterThanOrEqual(40)
    expect(a.position).toBeLessThan(40.05)
  })

  it('B ainda carregando quando A chega ao ponto: as rampas ficam agendadas e o alinhamento espera o play()', () => {
    const a = new FakeChannel({ position: 39.96875 })
    const b = new FakeChannel({ status: 'loading', position: 4, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(300)).toBe(false)
    expect(a.fades).toEqual([{ duration: 3, kind: 'manual', curve: 'equalPower', at: 300.03125 }])
    expect(b.entries).toEqual([{ at: 300.03125, duration: 3 }])
    expect(b.seeks).toEqual([])
    expect(b.rates).toEqual([])
    // O play() resolve atrasado, com A já depois do ponto: longe, mas só dá para empurrar.
    a.position = 40.125
    b.status = 'playing'
    expect(entry.tick(300.15625)).toBe(false)
    expect(b.seeks).toEqual([])
    expect(b.rates).toEqual([1.1])
    a.position = 41
    expect(entry.tick(301.03125)).toBe(true)
    expect(b.rate).toBe(1)
  })

  it('A pulada para além de exitAt + 1 sem agendar: agenda na hora e acaba', () => {
    const a = new FakeChannel({ position: 38.5 })
    const b = new FakeChannel({ position: 4.5, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(800)).toBe(false)
    a.position = 41.5
    expect(entry.tick(800.25)).toBe(true)
    expect(a.fades).toEqual([{ duration: 3, kind: 'manual', curve: 'equalPower', at: 800.25 }])
    expect(b.entries).toEqual([{ at: 800.25, duration: 3 }])
    expect(b.seeks).toEqual([])
  })
})

describe('AlignedEntry: o operador continua mandando', () => {
  it.each([
    ['pausada', 'paused'],
    ['parada', 'stopping'],
    ['acabada', 'ended'],
    ['abaixada pelo operador', 'fading'],
  ] as const)('A %s no pré-rolo: a troca é desfeita (B para sem soar, A volta a poder emendar), na velocidade normal', (_, status) => {
    const a = new FakeChannel({ position: 38.5 })
    const b = new FakeChannel({ position: 4.55, openAt: 4 }) // 50 ms adiantada
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(500)).toBe(false)
    expect(b.rate).toBe(0.9)
    a.status = status
    a.fadeKind = status === 'fading' ? 'manual' : null
    expect(entry.tick(500.02)).toBe(true)
    expect(b.stops).toBe(1)
    expect(b.entries).toEqual([])
    expect(a.rearms).toBe(1)
    expect(b.rate).toBe(1)
    expect(a.fades).toEqual([])
    expect(b.seeks).toEqual([])
    expect(entry.committed).toBe(false)
  })

  it('A pausada antes de B começar: B nem começa, e a troca é desfeita', () => {
    const a = new FakeChannel({ position: 38, status: 'paused' })
    const b = new FakeChannel({ status: 'loading', started: false, position: 0, openAt: 0 })
    const entry = new AlignedEntry(a, b, { ...BEAT, startAt: 0.5 }, noCommit)
    expect(entry.tick(600)).toBe(true)
    expect(b.starts).toBe(0)
    expect(b.stops).toBe(1)
    expect(b.entries).toEqual([])
    expect(a.rearms).toBe(1)
    expect(b.rate).toBe(1)
  })

  it('o fade automático do fim do corte em A não conta como o operador abaixar', () => {
    const a = new FakeChannel({ position: 39, status: 'fading' })
    a.fadeKind = 'auto'
    const b = new FakeChannel({ position: 5, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(650)).toBe(false)
    expect(b.entries).toEqual([])
  })

  it.each(['fading', 'paused', 'stopping', 'ended', 'error'] as const)(
    'B %s (o operador abaixou, pausou ou parou): a entrada acaba sem mexer em B nem em A',
    (status) => {
      const a = new FakeChannel({ position: 39 })
      const b = new FakeChannel({ position: 5, openAt: 4, status })
      const entry = new AlignedEntry(a, b, BEAT, noCommit)
      expect(entry.tick(700)).toBe(true)
      expect(b.touched).toBe(0)
      expect(b.rates).toEqual([])
      expect(a.fades).toEqual([])
      expect(a.rearms).toBe(0)
    },
  )

  it('PARAR TUDO (as duas paradas, B ainda por começar): a entrada acaba sem mexer em nada', () => {
    const a = new FakeChannel({ position: 38.5, status: 'stopping' })
    const b = new FakeChannel({ status: 'ended', started: false, position: null, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(750)).toBe(true)
    expect(a.touched + b.touched + b.rates.length).toBe(0)
  })

  it('PARAR TUDO com a troca já agendada: acaba', () => {
    const a = new FakeChannel({ position: 39.96875 })
    const b = new FakeChannel({ position: 5.96875, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(760)).toBe(false)
    a.status = 'stopping'
    b.status = 'stopping'
    expect(entry.tick(760.02)).toBe(true)
    expect(b.entries).toHaveLength(1)
  })

  it('troca agendada com B ainda por começar e A pausada: B começa e sobe no t0 já agendado', () => {
    const a = new FakeChannel({ position: 39.96875 })
    // B entra no ponto em que abre: só começa 30 ms antes do ponto, depois da troca agendada.
    const b = new FakeChannel({ status: 'loading', started: false, position: 4, openAt: 4 })
    const entry = new AlignedEntry(a, b, { ...BEAT, startAt: 4 }, noCommit)
    expect(entry.tick(1000)).toBe(false)
    expect(b.starts).toBe(0)
    expect(b.entries).toEqual([{ at: 1000.03125, duration: 3 }])
    a.status = 'paused'
    expect(entry.tick(1000.02)).toBe(true)
    expect(b.starts).toBe(1)
    expect(b.entries).toHaveLength(1)
  })

  it('A voltou para antes do ponto depois da troca agendada: para de alinhar (não busca B, que já soa)', () => {
    const a = new FakeChannel({ position: 39.96875 })
    const b = new FakeChannel({ position: 5.96875, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(1100)).toBe(false)
    a.position = 30
    expect(entry.tick(1100.02)).toBe(true)
    expect(b.seeks).toEqual([])
  })

  it('acabada, não mexe em mais nada', () => {
    const a = new FakeChannel({ position: 39, status: 'paused' })
    const b = new FakeChannel({ position: 5, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(1200)).toBe(true)
    a.status = 'playing'
    a.position = 39.96875
    expect(entry.tick(1200.02)).toBe(true)
    expect(a.fades).toEqual([])
    expect(b.entries).toEqual([])
    expect([b.stops, a.rearms]).toEqual([1, 1]) // só a troca desfeita no primeiro passo
  })
})

describe('AlignedEntry: a velocidade de B sempre volta a 1 no fim', () => {
  /** B 50 ms adiantada e já empurrada a 0,9. */
  function nudged() {
    const a = new FakeChannel({ position: 39 })
    const b = new FakeChannel({ position: 5.05, openAt: 4 })
    const entry = new AlignedEntry(a, b, BEAT, noCommit)
    expect(entry.tick(900)).toBe(false)
    expect(b.rate).toBe(0.9)
    return { a, b, entry }
  }

  it('o operador abaixou B', () => {
    const { b, entry } = nudged()
    b.status = 'fading'
    expect(entry.tick(900.02)).toBe(true)
    expect(b.rate).toBe(1)
    expect(b.entries).toEqual([])
  })

  it('A acabou depois da troca agendada', () => {
    const { a, b, entry } = nudged()
    a.position = 39.96875
    expect(entry.tick(901)).toBe(false)
    a.status = 'ended'
    a.position = null
    expect(entry.tick(901.02)).toBe(true)
    expect(b.rate).toBe(1)
  })

  it('1 s depois do ponto, ainda desalinhada', () => {
    const { a, entry, b } = nudged()
    a.position = 41
    expect(entry.tick(902)).toBe(true)
    expect(b.rate).toBe(1)
  })
})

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
