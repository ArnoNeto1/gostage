import { describe, expect, it } from 'vitest'
import {
  clampEnd,
  clampStart,
  clockText,
  keyMove,
  maxStart,
  minEnd,
  nudgeEnd,
  nudgeStart,
  rulerStep,
  spokenTime,
  timeToX,
  xToTime,
} from '../src/components/waveform/geometry'
import { createCue, createPad } from '../src/domain/defaults'
import { normalizeCue, normalizePad } from '../src/domain/validation'

describe('tempo ↔ posição na forma de onda', () => {
  it('converte nos dois sentidos, sempre dentro da onda e do arquivo', () => {
    expect(timeToX(30, 120, 600)).toBe(150)
    expect(xToTime(150, 120, 600)).toBe(30)
    expect(timeToX(-5, 120, 600)).toBe(0)
    expect(timeToX(500, 120, 600)).toBe(600)
    expect(xToTime(-20, 120, 600)).toBe(0)
    expect(xToTime(900, 120, 600)).toBe(120)
  })

  it('duração ou largura desconhecida: 0 (sem dividir por zero)', () => {
    expect(timeToX(30, 0, 600)).toBe(0)
    expect(xToTime(150, 120, 0)).toBe(0)
    expect(timeToX(Number.NaN, 120, 600)).toBe(0)
  })
})

describe('alça do Começo', () => {
  it('fica no décimo de segundo; no início do arquivo grava 0', () => {
    expect(clampStart(12.34, 120, null)).toBe(12.3)
    expect(clampStart(12.36, 120, null)).toBe(12.4)
    expect(clampStart(0.04, 120, null)).toBe(0)
    expect(clampStart(-3, 120, null)).toBe(0)
  })

  it('nunca passa do Fim menos o trecho mínimo (0,1 s), nem do fim do arquivo', () => {
    expect(clampStart(50, 120, 30)).toBe(29.9)
    expect(maxStart(185.37, null)).toBe(185.2)
    expect(clampStart(500, 185.37, null)).toBe(185.2)
    expect(maxStart(120, 300)).toBe(119.9) // Fim além do arquivo: vale o fim do arquivo
    expect(maxStart(0.05, null)).toBe(0) // arquivo menor que o trecho mínimo
  })
})

describe('alça do Fim', () => {
  it('pelo menos o trecho mínimo depois do Começo', () => {
    expect(minEnd(12.3)).toBe(12.4)
    expect(clampEnd(5, 120, 12.3)).toBe(12.4)
    expect(clampEnd(60.04, 120, 12.3)).toBe(60)
  })

  it('arrastada até o fim do arquivo (a 0,05 s ou menos) grava "até o fim" (null)', () => {
    expect(clampEnd(119.97, 120, 0)).toBeNull()
    expect(clampEnd(119.96, 120, 0)).toBeNull() // vira 120,0 no décimo
    expect(clampEnd(119.9, 120, 0)).toBe(119.9)
    expect(clampEnd(3.02, 3.04, 0)).toBeNull()
    expect(clampEnd(500, 120, 0)).toBeNull()
  })

  it('o que as alças gravam passa na validação do projeto sem virar "até o fim" (0,2 → 0,3)', () => {
    const trimIn = clampStart(0.2, 10, null)
    const trimOut = clampEnd(0.25, 10, trimIn)
    expect([trimIn, trimOut]).toEqual([0.2, 0.3])
    expect(normalizeCue(createCue({ trimIn, trimOut })).trimOut).toBe(0.3)
    expect(normalizePad(createPad('A', 0, { trimIn: 2.9, trimOut: minEnd(2.9) })).trimOut).toBe(3)
    expect(normalizeCue(createCue({ trimIn: maxStart(10, 0.3), trimOut: 0.3 })).trimOut).toBe(0.3)
  })
})

describe('teclado nas alças', () => {
  it('setas ±0,1 s; Shift ±1 s; Home/End vão ao mínimo/máximo; outras teclas não são da alça', () => {
    expect(keyMove('ArrowRight', false)).toBe(0.1)
    expect(keyMove('ArrowUp', false)).toBe(0.1)
    expect(keyMove('ArrowLeft', false)).toBe(-0.1)
    expect(keyMove('ArrowDown', true)).toBe(-1)
    expect(keyMove('Home', false)).toBe('min')
    expect(keyMove('End', false)).toBe('max')
    expect(keyMove('a', false)).toBeNull()
    expect(keyMove('PageDown', false)).toBeNull() // fica com o passador de slides
  })

  it('Começo: passos no décimo, presos entre 0 e o Fim', () => {
    expect(nudgeStart(0.1, 12.3, 120, null)).toBe(12.4)
    expect(nudgeStart(-0.1, 12.4, 120, null)).toBe(12.3)
    expect(nudgeStart(-1, 0.5, 120, null)).toBe(0)
    expect(nudgeStart(1, 29.5, 120, 30)).toBe(29.9)
    expect(nudgeStart('min', 50, 120, null)).toBe(0)
    expect(nudgeStart('max', 0, 120, 30)).toBe(29.9)
  })

  it('Fim: saindo de "até o fim" vai para o décimo de antes; passando do fim do arquivo volta a "até o fim"', () => {
    expect(nudgeEnd(-0.1, 185.37, 185.37, 0)).toBe(185.3)
    expect(nudgeEnd(0.1, 185.3, 185.37, 0)).toBeNull()
    expect(nudgeEnd(-1, 10.4, 120, 10)).toBe(10.1)
    expect(nudgeEnd('max', 60, 120, 10)).toBeNull()
    expect(nudgeEnd('min', 60, 120, 10)).toBe(10.1)
  })
})

describe('tempo escrito', () => {
  it('na tela: minutos, segundos e décimos com vírgula', () => {
    expect(clockText(83.5)).toBe('1:23,5')
    expect(clockText(12.5)).toBe('0:12,5')
  })

  it('para o leitor de tela, por extenso', () => {
    expect(spokenTime(83.5)).toBe('1 minuto e 23,5 segundos')
    expect(spokenTime(12.5)).toBe('12,5 segundos')
    expect(spokenTime(1)).toBe('1 segundo')
    expect(spokenTime(60)).toBe('1 minuto')
    expect(spokenTime(125)).toBe('2 minutos e 5 segundos')
  })

  it('régua: o menor intervalo que deixa espaço entre as marcas', () => {
    expect(rulerStep(240, 700)).toBe(30)
    expect(rulerStep(3, 530)).toBe(0.5)
    expect(rulerStep(0, 530)).toBeGreaterThan(0)
  })
})
