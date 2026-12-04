import { describe, expect, it } from 'vitest'
import { canStep, stepVolume } from '../src/components/cues/volumeStep'

describe('botões − e + do volume da faixa: o passo de 5%', () => {
  it('vai para o múltiplo de 5% seguinte no sentido pedido', () => {
    expect(stepVolume(1.02, 1)).toBeCloseTo(1.05, 6)
    expect(stepVolume(1.02, -1)).toBeCloseTo(1, 6)
  })

  it('de um múltiplo de 5% anda 5%', () => {
    expect(stepVolume(1, 1)).toBeCloseTo(1.05, 6)
    expect(stepVolume(1, -1)).toBeCloseTo(0.95, 6)
  })

  it('não tropeça na vírgula flutuante (70% vira 75%, não fica em 70%)', () => {
    expect(stepVolume(0.7, 1)).toBeCloseTo(0.75, 6)
  })

  it('fica dentro de 0% a 150%', () => {
    expect(stepVolume(0.03, -1)).toBeCloseTo(0, 6)
    expect(stepVolume(1.48, 1)).toBeCloseTo(1.5, 6)
    expect(stepVolume(1.5, 1)).toBeCloseTo(1.5, 6)
    expect(stepVolume(0, -1)).toBeCloseTo(0, 6)
  })
})

describe('botões − e + do volume da faixa: quando ficam apagados', () => {
  it('o − apaga em 0% e o + apaga em 150%', () => {
    expect(canStep(0, -1)).toBe(false)
    expect(canStep(1.5, 1)).toBe(false)
  })

  it('entre os limites os dois valem', () => {
    expect(canStep(1, 1)).toBe(true)
    expect(canStep(0.01, -1)).toBe(true)
  })
})
