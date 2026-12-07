import { describe, expect, it } from 'vitest'
import {
  LOWER_MODE_OPTIONS,
  canRaise,
  lowerButton,
  lowerLine,
  lowerModeHint,
  showLowerLevel,
  topLowerButton,
} from '../src/app/lowerText'
import { PREVIEW_PREFIX } from '../src/audio/decisions'
import type { ChannelInfo } from '../src/audio/types'

// Rótulos e regras da interface do Abaixar/Subir (lógica pura, só `status` + `lowered`).

type State = Pick<ChannelInfo, 'status' | 'lowered'>
const ch = (status: ChannelInfo['status'], lowered: ChannelInfo['lowered']): State => ({ status, lowered })

describe('canRaise: lowered sozinho não basta', () => {
  it('abaixada e tocando ou pausada: pode subir', () => {
    expect(canRaise(ch('playing', 'fundo'))).toBe(true)
    expect(canRaise(ch('playing', 'mudo'))).toBe(true)
    expect(canRaise(ch('playing', 'pausa'))).toBe(true)
    expect(canRaise(ch('paused', 'pausa'))).toBe(true)
  })
  it('sem Abaixar: não sobe', () => {
    expect(canRaise(ch('playing', null))).toBe(false)
    expect(canRaise(ch('paused', null))).toBe(false)
  })
  it('abaixada que sai por fade ou parada: o Subir não age', () => {
    expect(canRaise(ch('fading', 'fundo'))).toBe(false)
    expect(canRaise(ch('stopping', 'mudo'))).toBe(false)
    expect(canRaise(ch('ended', 'fundo'))).toBe(false)
  })
})

describe('botão da faixa', () => {
  it('Abaixar quando não pode subir; Subir quando pode', () => {
    expect(lowerButton(ch('playing', null))).toEqual({ action: 'lower', label: 'Abaixar', disabled: false })
    expect(lowerButton(ch('playing', 'fundo'))).toEqual({ action: 'raise', label: 'Subir', disabled: false })
    expect(lowerButton(ch('paused', 'pausa'))).toEqual({ action: 'raise', label: 'Subir', disabled: false })
  })
  it('abaixada saindo por fade: o botão fica desligado', () => {
    expect(lowerButton(ch('fading', 'fundo')).disabled).toBe(true)
  })
})

describe('texto da linha', () => {
  it('fundo, muda e pausada pelo Abaixar', () => {
    expect(lowerLine(ch('playing', 'fundo'))).toBe('abaixada (fundo)')
    expect(lowerLine(ch('playing', 'mudo'))).toBe('abaixada (muda)')
    expect(lowerLine(ch('paused', 'pausa'))).toBe('pausada pelo Abaixar')
  })
  it('descendo para a pausa: abaixando…', () => {
    expect(lowerLine(ch('playing', 'pausa'))).toBe('abaixando…')
  })
  it('sem Abaixar, ou saindo por fade: sem texto próprio', () => {
    expect(lowerLine(ch('playing', null))).toBeNull()
    expect(lowerLine(ch('paused', null))).toBeNull()
    expect(lowerLine(ch('fading', 'fundo'))).toBeNull()
    expect(lowerLine(ch('stopping', 'pausa'))).toBeNull()
  })
})

type Top = Pick<ChannelInfo, 'cueId' | 'status' | 'lowered'>
const tc = (status: ChannelInfo['status'], lowered: ChannelInfo['lowered'], cueId = 'c1'): Top => ({ cueId, status, lowered })
const pv = (status: ChannelInfo['status'], lowered: ChannelInfo['lowered']): Top => tc(status, lowered, `${PREVIEW_PREFIX}x`)

describe('botão Abaixar tudo do topo', () => {
  it('sem faixa que possa subir: Abaixar tudo', () => {
    expect(topLowerButton([])).toEqual({ action: 'lower', label: 'Abaixar tudo', raisable: 0 })
    expect(topLowerButton([tc('playing', null)]).action).toBe('lower')
    expect(topLowerButton([tc('fading', 'fundo')]).action).toBe('lower')
  })
  it('estado misto (uma abaixada, uma a 100%): Abaixar tudo, a sala silencia primeiro', () => {
    expect(topLowerButton([tc('playing', 'fundo'), tc('playing', null)]).action).toBe('lower')
    expect(topLowerButton([tc('playing', 'fundo'), tc('loading', null)]).action).toBe('lower')
  })
  it('todas as que tocam abaixadas: Subir tudo, contando só as que podem', () => {
    expect(
      topLowerButton([tc('playing', 'fundo'), tc('fading', null), tc('fading', 'mudo'), tc('paused', 'pausa'), tc('paused', null)]),
    ).toEqual({ action: 'raise', label: 'Subir tudo', raisable: 2 })
  })
  it('faixa saindo por fade ou pausada à mão não conta como a 100%', () => {
    expect(topLowerButton([tc('playing', 'fundo'), tc('fading', null), tc('paused', null)]).action).toBe('raise')
  })
  it('prévia do fone fora da conta', () => {
    expect(topLowerButton([pv('playing', 'fundo')])).toEqual({ action: 'lower', label: 'Abaixar tudo', raisable: 0 })
    expect(topLowerButton([tc('playing', 'fundo'), pv('playing', null)]).action).toBe('raise')
    expect(topLowerButton([tc('playing', 'fundo'), pv('playing', 'fundo')]).raisable).toBe(1)
  })
})

describe('dica do Abaixar tudo pelo jeito escolhido', () => {
  it('um texto por jeito', () => {
    expect(lowerModeHint('fundo')).toBe('Músicas abaixam e continuam')
    expect(lowerModeHint('mudo')).toBe('Músicas silenciam e continuam')
    expect(lowerModeHint('pausa')).toBe('Músicas silenciam e pausam')
  })
})

describe('Ajustes', () => {
  it('as três opções, com os textos do brief', () => {
    expect(LOWER_MODE_OPTIONS).toEqual([
      ['fundo', 'Desce até um fundo baixo e a música continua'],
      ['mudo', 'Desce até o silêncio e a música continua'],
      ['pausa', 'Desce até o silêncio e pausa'],
    ])
  })
  it('Volume do fundo só com a primeira opção', () => {
    expect(showLowerLevel('fundo')).toBe(true)
    expect(showLowerLevel('mudo')).toBe(false)
    expect(showLowerLevel('pausa')).toBe(false)
  })
})
