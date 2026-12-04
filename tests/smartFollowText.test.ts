import { describe, expect, it } from 'vitest'
import { BEATS_CREDIT, describeRhythm, smartFollowBlock, type SmartFollowConditions } from '../src/audio/transition/smartFollowText'
import type { AssetRhythm } from '../src/domain/types'

const ok: SmartFollowConditions = { desktop: true, sharedBuffers: true, unavailable: null, tag: 'fundo' }

/** Batidas a cada 60/bpm s, com o primeiro tempo de cada compasso marcado (ou não). */
function analyzed(bpm: number, downbeatEvery: number | null, strength = 255): AssetRhythm {
  const period = 60 / bpm
  const beats = Float32Array.from({ length: 60 }, (_, i) => 1 + i * period)
  const downbeats = downbeatEvery === null ? new Float32Array(0) : Float32Array.from(beats.filter((_, i) => i % downbeatEvery === 0))
  return { status: 'analyzed', version: 1, beats, downbeats, strength: new Uint8Array(beats.length).fill(strength) }
}

describe('smartFollowBlock', () => {
  it('sem condição que impeça: null', () => {
    expect(smartFollowBlock(ok)).toBeNull()
  })

  it('só no app de Windows', () => {
    expect(smartFollowBlock({ ...ok, desktop: false })).toBe('Disponível no app de Windows')
  })

  it('WebView2 antigo, sem buffers compartilhados', () => {
    expect(smartFollowBlock({ ...ok, sharedBuffers: false })).toBe('Atualize o WebView2 Runtime para usar a troca inteligente')
  })

  it('o motivo da fila vem depois', () => {
    expect(smartFollowBlock({ ...ok, unavailable: 'Sem modelo' })).toBe('Sem modelo')
  })

  it('o hino toca sempre até o fim', () => {
    expect(smartFollowBlock({ ...ok, tag: 'hino' })).toBe('O hino toca sempre até o fim.')
  })

  it('a ordem: app, WebView2, fila, hino', () => {
    const all = { desktop: false, sharedBuffers: false, unavailable: 'x', tag: 'hino' } as const
    expect(smartFollowBlock(all)).toBe('Disponível no app de Windows')
    expect(smartFollowBlock({ ...all, desktop: true })).toBe('Atualize o WebView2 Runtime para usar a troca inteligente')
    expect(smartFollowBlock({ ...all, desktop: true, sharedBuffers: true })).toBe('x')
    expect(smartFollowBlock({ ...all, desktop: true, sharedBuffers: true, unavailable: null })).toBe('O hino toca sempre até o fim.')
  })
})

describe('describeRhythm', () => {
  it('sem ritmo ainda', () => {
    expect(describeRhythm(null, 200)).toBe('Esperando a análise das batidas (roda no modo edição, com tudo em silêncio).')
    expect(describeRhythm(undefined, 200)).toBe('Esperando a análise das batidas (roda no modo edição, com tudo em silêncio).')
  })

  it('pulada e falha', () => {
    expect(describeRhythm({ status: 'skipped', version: 1 }, 200)).toBe('Longa demais para a análise das batidas.')
    expect(describeRhythm({ status: 'failed', version: 1 }, 200)).toBe('Não deu para analisar as batidas desta música.')
  })

  it('analisada: batida firme, pulso e nada', () => {
    expect(describeRhythm(analyzed(124, 4), 60)).toBe('124 BPM, compasso de 4.')
    expect(describeRhythm(analyzed(124, null), 60)).toBe('124 BPM, compasso irregular.')
    expect(describeRhythm(analyzed(124, 4, 10), 60)).toBe('Sem batida clara.')
  })

  it('o crédito do modelo', () => {
    expect(BEATS_CREDIT).toBe('Batidas por IA no próprio computador, sem internet: modelo Beat This!, da Universidade Johannes Kepler de Linz, licença MIT.')
  })
})
