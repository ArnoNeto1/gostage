import { describe, expect, it } from 'vitest'
import { FADER_RAMP, MICRO_FADE } from '../src/audio/constants'
import { primeParam, rampEqualPower, rampTo, rampWith, rampWithAt, scheduleEndRamp, type RampableParam } from '../src/audio/ramp'

type Call = { op: 'cancel' | 'set' | 'ramp'; value?: number; time: number }

class FakeParam implements RampableParam {
  value: number
  readonly calls: Call[] = []

  constructor(value: number) {
    this.value = value
  }

  cancelScheduledValues(time: number): void {
    this.calls.push({ op: 'cancel', time })
  }

  setValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'set', value, time })
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'ramp', value, time })
  }
}

describe('rampTo (fades sem estalo)', () => {
  it('cancela, congela o valor atual e rampa linear até o alvo — nessa ordem', () => {
    const param = new FakeParam(0.8)
    const end = rampTo(param, 0.18, 0.6, 10)

    expect(param.calls.map((c) => c.op)).toEqual(['cancel', 'set', 'ramp'])
    expect(param.calls[0].time).toBe(10)
    expect(param.calls[1]).toMatchObject({ value: 0.8, time: 10 })
    expect(param.calls[2].value).toBe(0.18)
    expect(param.calls[2].time).toBeCloseTo(10.6)
    expect(end).toBeCloseTo(10.6)
  })

  it('nunca rampa em menos de 20 ms — nem num stop "imediato"', () => {
    const param = new FakeParam(1)
    const end = rampTo(param, 0, 0, 5)
    expect(MICRO_FADE).toBe(0.02)
    expect(end).toBeCloseTo(5 + MICRO_FADE)
    expect(param.calls[2]).toMatchObject({ op: 'ramp', value: 0 })
    expect(param.calls[2].time).toBeCloseTo(5.02)
  })

  it('aceita uma duração mínima própria (ex.: fader ao vivo)', () => {
    const param = new FakeParam(1)
    expect(rampTo(param, 0.5, 0.001, 2, FADER_RAMP)).toBeCloseTo(2 + FADER_RAMP)
  })

  it('protege contra alvo/duração inválidos (NaN, negativos)', () => {
    const param = new FakeParam(0.5)
    const end = rampTo(param, Number.NaN, Number.NaN, 1)
    expect(param.calls[2].value).toBe(0)
    expect(end).toBeCloseTo(1 + MICRO_FADE)

    const other = new FakeParam(0.5)
    rampTo(other, -3, 1, 0)
    expect(other.calls[2].value).toBe(0)
  })
})

describe('rampEqualPower (transição cruzada sem queda de volume)', () => {
  const ramps = (param: FakeParam) => param.calls.filter((c) => c.op === 'ramp')

  it('a faixa que sobe e a que desce somam sempre a mesma potência', () => {
    const entra = new FakeParam(0)
    const sai = new FakeParam(1)
    rampEqualPower(entra, 1, 4, 10)
    rampEqualPower(sai, 0, 4, 10)
    const subida = ramps(entra)
    const descida = ramps(sai)
    expect(subida).toHaveLength(16)
    subida.forEach((ponto, i) => {
      expect(ponto.time).toBeCloseTo(descida[i].time)
      expect((ponto.value ?? 0) ** 2 + (descida[i].value ?? 0) ** 2).toBeCloseTo(1, 6)
    })
    expect(subida.at(-1)).toMatchObject({ value: 1 })
    expect(descida.at(-1)).toMatchObject({ value: 0 })
  })

  it('no meio cada uma está em 71% (−3 dB), não em 50% como na rampa linear', () => {
    const entra = new FakeParam(0)
    rampEqualPower(entra, 1, 4, 0)
    const meio = ramps(entra)[7]
    expect(meio.time).toBeCloseTo(2)
    expect(meio.value).toBeCloseTo(Math.SQRT1_2, 6)
  })

  it('começa do valor atual (cancelar no meio não estala) e respeita os 20 ms mínimos', () => {
    const param = new FakeParam(0.4)
    const end = rampEqualPower(param, 0, 0, 3)
    expect(param.calls.slice(0, 2)).toEqual([
      { op: 'cancel', time: 3 },
      { op: 'set', value: 0.4, time: 3 },
    ])
    expect(end).toBeCloseTo(3 + MICRO_FADE)
  })
})

describe('rampWithAt (rampa que começa num instante marcado: a troca na batida)', () => {
  it('até o instante, o ganho fica parado no valor de agora; então a rampa pedida, a partir dele', () => {
    const param = new FakeParam(1)
    const end = rampWithAt('equalPower', param, 0, 2, 10, 10.04)
    expect(param.calls.slice(0, 4)).toEqual([
      { op: 'cancel', time: 10 },
      { op: 'set', value: 1, time: 10 },
      { op: 'cancel', time: 10.04 },
      { op: 'set', value: 1, time: 10.04 },
    ])
    const ramps = param.calls.slice(4)
    expect(ramps).toHaveLength(16)
    expect(ramps[0].time).toBeCloseTo(10.04 + 2 / 16, 9)
    expect(ramps[15]).toEqual({ op: 'ramp', value: 0, time: 12.04 })
    expect(end).toBe(12.04)
  })

  it('instante que já passou (ou inválido): a rampa começa agora, como rampWith', () => {
    const late = new FakeParam(0)
    const expected = new FakeParam(0)
    expect(rampWithAt('linear', late, 1, 0.5, 10, 9.9)).toBe(rampWith('linear', expected, 1, 0.5, 10))
    expect(late.calls).toEqual(expected.calls)
    const invalid = new FakeParam(0)
    rampWithAt('linear', invalid, 1, 0.5, 10, Number.NaN)
    expect(invalid.calls).toEqual(expected.calls)
  })
})

describe('scheduleEndRamp (fim agendado de um efeito que acaba sozinho)', () => {
  it('depois do ataque, desce de 1 a 0 nos últimos 20 ms, terminando no fim do trecho', () => {
    const param = new FakeParam(0)
    const attackEnd = rampTo(param, 1, 0.5, 10)
    scheduleEndRamp(param, 10, attackEnd, 12)
    const [set, ramp] = param.calls.slice(-2)
    expect(set).toMatchObject({ op: 'set', value: 1 })
    expect(set.time).toBeCloseTo(12 - MICRO_FADE)
    expect(ramp).toEqual({ op: 'ramp', value: 0, time: 12 })
  })

  it('trecho mais curto que o ataque: o ataque para no nível em que estiver e desce dali', () => {
    const param = new FakeParam(0)
    const attackEnd = rampTo(param, 1, 2, 10) // entrada gradual de 2 s num trecho de 1,02 s
    scheduleEndRamp(param, 10, attackEnd, 11.02)
    const calls = param.calls.slice(3)
    expect(calls.slice(0, 2)).toEqual([
      { op: 'cancel', time: 10 },
      { op: 'set', value: 0, time: 10 },
    ])
    expect(calls[2]).toMatchObject({ op: 'ramp' })
    expect(calls[2].value).toBeCloseTo(0.5)
    expect(calls[2].time).toBeCloseTo(11)
    expect(calls[3]).toEqual({ op: 'ramp', value: 0, time: 11.02 })
    expect(calls).toHaveLength(4)
  })
})

describe('primeParam', () => {
  it('define o valor na hora (só para nós ainda mudos), sem rampa', () => {
    const param = new FakeParam(1)
    primeParam(param, 0, 2)
    expect(param.calls).toEqual([
      { op: 'cancel', time: 2 },
      { op: 'set', value: 0, time: 2 },
    ])
  })
})
