import { describe, expect, it } from 'vitest'
import { VAMP_EXACT_FROM } from '../src/audio/vampTurn'
import {
  VAMP_SNAP,
  defaultVampSection,
  dragVampMarker,
  nudgeVampMarker,
  snapToDownbeat,
  vampEdgeWarning,
  vampMarkerLimits,
} from '../src/components/waveform/vampSection'
import { MIN_VAMP } from '../src/domain/validation'

// Repetir trecho no editor: o encaixe dos marcadores nos tempos fortes, os limites (dentro da região, com o
// trecho mínimo), o teclado, o trecho padrão ao ligar e o aviso do trecho colado no começo do arquivo.

/** Tempos fortes de 2 em 2 s (um compasso de 4 tempos a 120 bpm), de 0,5 a 20,5 s. */
const beats = Float32Array.from({ length: 11 }, (_, i) => 0.5 + 2 * i)

describe('encaixe nos tempos fortes', () => {
  it('gruda no tempo forte mais perto, a até 0,3 s, dos dois lados', () => {
    expect(VAMP_SNAP).toBe(0.3)
    expect(snapToDownbeat(4.3, beats)).toBe(4.5)
    expect(snapToDownbeat(4.79, beats)).toBe(4.5)
    expect(snapToDownbeat(6.25, beats)).toBe(6.5)
    expect(snapToDownbeat(0.3, beats)).toBe(0.5) // antes do primeiro
    expect(snapToDownbeat(20.7, beats)).toBe(20.5) // depois do último
  })

  it('mais longe que 0,3 s de qualquer tempo forte, fica livre', () => {
    expect(snapToDownbeat(5.5, beats)).toBe(5.5)
    expect(snapToDownbeat(4.85, beats)).toBe(4.85)
    expect(snapToDownbeat(30, beats)).toBe(30)
  })

  it('sem análise (ou sem tempos fortes), fica livre', () => {
    expect(snapToDownbeat(4.3, null)).toBe(4.3)
    expect(snapToDownbeat(4.3, new Float32Array(0))).toBe(4.3)
  })

  it('o tempo forte sai limpo, no milissegundo (sem o ruído do Float32)', () => {
    const odd = Float32Array.from([10.123])
    expect(Number(odd[0])).not.toBe(10.123)
    expect(snapToDownbeat(10.2, odd)).toBe(10.123)
  })
})

describe('limites dos marcadores', () => {
  const region = { start: 3, end: 40 }
  const section = { vampStart: 10, vampEnd: 18 }

  it('o Início vai do começo da região até o trecho mínimo antes do Fim; o Fim, do mínimo depois do Início ao fim da região', () => {
    expect(vampMarkerLimits('start', section, region)).toEqual({ min: 3, max: 18 - MIN_VAMP })
    expect(vampMarkerLimits('end', section, region)).toEqual({ min: 10 + MIN_VAMP, max: 40 })
  })

  it('arrastar sem análise: livre, no décimo de segundo, preso aos limites', () => {
    expect(dragVampMarker('start', 7.34, section, region, null)).toBe(7.3)
    expect(dragVampMarker('start', 1, section, region, null)).toBe(3)
    expect(dragVampMarker('start', 17.8, section, region, null)).toBe(17)
    expect(dragVampMarker('end', 25.06, section, region, null)).toBe(25.1)
    expect(dragVampMarker('end', 10.2, section, region, null)).toBe(11)
    expect(dragVampMarker('end', 55, section, region, null)).toBe(40)
  })

  it('arrastar com as batidas: gruda no tempo forte; se ele cai fora dos limites, fica no limite', () => {
    expect(dragVampMarker('start', 8.7, section, region, beats)).toBe(8.5)
    expect(dragVampMarker('end', 18.3, section, region, beats)).toBe(18.5)
    expect(dragVampMarker('end', 22.3, section, region, beats)).toBe(22.3) // depois do último tempo forte: livre
    // 2,5 s seria o tempo forte, mas a região começa em 3 s.
    expect(dragVampMarker('start', 2.8, section, region, beats)).toBe(3)
    // 10,5 s seria o tempo forte, mas o Fim não chega a menos de 1 s do Início (10 s).
    expect(dragVampMarker('end', 10.6, section, region, beats)).toBe(11)
  })

  it('duração desconhecida (região sem fim): o Fim não tem teto', () => {
    expect(dragVampMarker('end', 500.04, section, { start: 0, end: Number.POSITIVE_INFINITY }, null)).toBe(500)
  })
})

describe('marcadores pelo teclado', () => {
  const region = { start: 3, end: 40 }
  const section = { vampStart: 12.345, vampEnd: 20.5 }

  it('setas: 0,1 s; com Shift, 1 s, a partir de onde o marcador está (sem encaixe)', () => {
    expect(nudgeVampMarker('start', 0.1, section, region)).toBe(12.445)
    expect(nudgeVampMarker('start', -1, section, region)).toBe(11.345)
    expect(nudgeVampMarker('end', 0.1, section, region)).toBe(20.6)
    expect(nudgeVampMarker('end', -1, section, region)).toBe(19.5)
  })

  it('Home e End: até o mínimo e o máximo do marcador', () => {
    expect(nudgeVampMarker('start', 'min', section, region)).toBe(3)
    expect(nudgeVampMarker('start', 'max', section, region)).toBe(19.5)
    expect(nudgeVampMarker('end', 'min', section, region)).toBe(13.345)
    expect(nudgeVampMarker('end', 'max', section, region)).toBe(40)
  })

  it('nunca passa dos limites', () => {
    expect(nudgeVampMarker('start', 1, { vampStart: 19.3, vampEnd: 20.5 }, region)).toBe(19.5)
    expect(nudgeVampMarker('end', -1, { vampStart: 12, vampEnd: 13.4 }, region)).toBe(13)
    expect(nudgeVampMarker('start', -0.1, { vampStart: 3.05, vampEnd: 10 }, region)).toBe(3)
  })

  it('End com a duração desconhecida: o Fim fica onde está', () => {
    expect(nudgeVampMarker('end', 'max', section, { start: 0, end: Number.POSITIVE_INFINITY })).toBe(20.5)
  })
})

describe('trecho padrão ao ligar', () => {
  it('com batidas: do primeiro tempo forte a partir do Trim In até 4 compassos depois', () => {
    expect(defaultVampSection({ start: 3, end: 60 }, beats)).toEqual({ vampStart: 4.5, vampEnd: 12.5 })
    // Trim In em cima de um tempo forte: ele mesmo.
    expect(defaultVampSection({ start: 4.5, end: 60 }, beats)).toEqual({ vampStart: 4.5, vampEnd: 12.5 })
  })

  it('com batidas e a região curta: os compassos inteiros que cabem; sem nenhum, até o fim da região', () => {
    expect(defaultVampSection({ start: 3, end: 9 }, beats)).toEqual({ vampStart: 4.5, vampEnd: 8.5 })
    expect(defaultVampSection({ start: 3, end: 6 }, beats)).toEqual({ vampStart: 4.5, vampEnd: 6 })
  })

  it('com batidas, mas sem trecho que caiba a partir do tempo forte (ou sem tempo forte na região): como sem batidas', () => {
    expect(defaultVampSection({ start: 3, end: 5 }, beats)).toEqual({ vampStart: 3, vampEnd: 4 })
    expect(defaultVampSection({ start: 21, end: 60 }, beats)).toEqual({ vampStart: 21, vampEnd: 29 })
  })

  it('sem batidas: do Trim In até 8 s depois', () => {
    expect(defaultVampSection({ start: 10, end: 60 }, null)).toEqual({ vampStart: 10, vampEnd: 18 })
    expect(defaultVampSection({ start: 0, end: Number.POSITIVE_INFINITY }, null)).toEqual({ vampStart: 0, vampEnd: 8 })
  })

  it('sem batidas e a região curta: até a metade dela (nunca menos que o trecho mínimo)', () => {
    expect(defaultVampSection({ start: 10, end: 20 }, null)).toEqual({ vampStart: 10, vampEnd: 15 })
    expect(defaultVampSection({ start: 0, end: 15 }, null)).toEqual({ vampStart: 0, vampEnd: 7.5 })
    expect(defaultVampSection({ start: 10, end: 11.5 }, null)).toEqual({ vampStart: 10, vampEnd: 11 })
  })

  it('região menor que o trecho mínimo: não há trecho', () => {
    expect(defaultVampSection({ start: 10, end: 10.6 }, null)).toBeNull()
    expect(defaultVampSection({ start: 10, end: 10.6 }, beats)).toBeNull()
  })
})

describe('aviso do trecho colado no começo do arquivo', () => {
  const text = 'O trecho começa colado no início do arquivo: a volta pode tropeçar. Comece o trecho um pouco depois.'

  it('antes de 0,1 s do começo do arquivo, avisa', () => {
    expect(VAMP_EXACT_FROM).toBe(0.1)
    expect(vampEdgeWarning(0)).toBe(text)
    expect(vampEdgeWarning(0.05)).toBe(text)
    expect(vampEdgeWarning(0.099)).toBe(text)
  })

  it('a partir de 0,1 s, não avisa', () => {
    expect(vampEdgeWarning(0.1)).toBeNull()
    expect(vampEdgeWarning(0.3 - 0.2)).toBeNull() // 0,09999… em ponto flutuante
    expect(vampEdgeWarning(10)).toBeNull()
  })
})
