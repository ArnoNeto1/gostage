import { describe, expect, it } from 'vitest'
import { canStartSeek, seekFraction, seekTarget } from '../src/components/cues/seekDrag'

describe('arrastar na barra da faixa: ponto do ponteiro → fração da barra', () => {
  it('converte a posição do ponteiro na fração da barra', () => {
    expect(seekFraction(150, 100, 200)).toBe(0.25)
  })

  it('fica dentro da barra quando o ponteiro sai dela', () => {
    expect(seekFraction(50, 100, 200)).toBe(0)
    expect(seekFraction(400, 100, 200)).toBe(1)
  })

  it('barra sem largura ou ponteiro inválido dá o começo', () => {
    expect(seekFraction(150, 100, 0)).toBe(0)
    expect(seekFraction(Number.NaN, 100, 200)).toBe(0)
  })
})

describe('arrastar na barra da faixa: fração → ponto da música', () => {
  const timing = { regionStart: 10, length: 100 }

  it('soma a fração do trecho ao Trim In', () => {
    expect(seekTarget(0.5, timing)).toBe(60)
  })

  it('fica dentro do trecho tocado', () => {
    expect(seekTarget(1.5, timing)).toBe(110)
    expect(seekTarget(-1, timing)).toBe(10)
  })

  it('não dá ponto quando a duração do trecho é desconhecida ou zero', () => {
    expect(seekTarget(0.5, { regionStart: 0, length: Number.POSITIVE_INFINITY })).toBeNull()
    expect(seekTarget(0.5, { regionStart: 0, length: 0 })).toBeNull()
  })
})

describe('arrastar na barra da faixa: quando pode começar', () => {
  it('no modo edição, o botão principal começa', () => {
    expect(canStartSeek(false, false, 0)).toBe(true)
  })

  it('no ao vivo, só com Alt (a mesma proteção do clique)', () => {
    expect(canStartSeek(true, false, 0)).toBe(false)
    expect(canStartSeek(true, true, 0)).toBe(true)
  })

  it('outro botão do mouse não começa', () => {
    expect(canStartSeek(false, false, 2)).toBe(false)
  })
})
