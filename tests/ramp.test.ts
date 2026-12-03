import { describe, expect, it } from 'vitest'
import { FADER_RAMP, MICRO_FADE } from '../src/audio/constants'
import { primeParam, rampTo, type RampableParam } from '../src/audio/ramp'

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
