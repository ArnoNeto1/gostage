import { describe, expect, it } from 'vitest'
import { goButtonText, waitTargetText, type GoButtonState } from '../src/components/cues/liveText'
import { deleteListQuestion, listTabName, listTabStatus, listTabTitle, playingListsSignature } from '../src/components/cues/listText'

const state: GoButtonState = { ready: true, hasCue: true, index: 4, total: 30, vamp: 'off' }

describe('legenda do TOCAR com várias listas', () => {
  it('põe o nome da lista antes da próxima', () => {
    expect(goButtonText({ ...state, listName: 'Entrada' }).caption).toBe('Entrada · Próxima: faixa 05 de 30')
    expect(goButtonText({ ...state, listName: 'Festa', kind: 'step' }).caption).toBe('Festa · Próxima: passo 05 de 30')
  })

  it('sem nome (uma lista só), fica como sempre', () => {
    expect(goButtonText(state).caption).toBe('Próxima: faixa 05 de 30')
  })

  it('o fim da lista e a lista vazia também citam a lista', () => {
    expect(goButtonText({ ...state, listName: 'Pausa', hasCue: false, index: -1 }).caption).toBe('Pausa · Fim do roteiro')
    expect(goButtonText({ ...state, listName: 'Pausa', hasCue: false, index: -1, total: 0 }).caption).toBe('Pausa · Roteiro vazio')
  })

  it('sem áudio ativo, o aviso não leva a lista', () => {
    expect(goButtonText({ ...state, listName: 'Entrada', ready: false }).caption).toBe('Ative o áudio para começar')
  })
})

describe('nome da aba', () => {
  it('mostra o nome sem espaços nas pontas', () => {
    expect(listTabName('  Festa ')).toBe('Festa')
  })

  it('nome vazio mostra "Lista"', () => {
    expect(listTabName('   ')).toBe('Lista')
  })
})

describe('indicadores da aba', () => {
  it('♪ para som tocando e ● para espera pendente', () => {
    expect(listTabStatus({ playing: true, waiting: false })).toBe('♪')
    expect(listTabStatus({ playing: false, waiting: true })).toBe('●')
    expect(listTabStatus({ playing: true, waiting: true })).toBe('♪ ●')
    expect(listTabStatus({ playing: false, waiting: false })).toBe('')
  })

  it('a dica da aba cita o que ela mostra, as duas coisas juntas quando há ♪ e ●', () => {
    expect(listTabTitle('Festa', { playing: true, waiting: true })).toBe('Festa: tem música tocando e espera pendente')
    expect(listTabTitle('Festa', { playing: true, waiting: false })).toBe('Festa: tem música tocando')
    expect(listTabTitle('Festa', { playing: false, waiting: true })).toBe('Festa: tem espera pendente')
    expect(listTabTitle('Festa', { playing: false, waiting: false })).toBe('Festa')
  })
})

describe('confirmação de excluir lista', () => {
  it('cita o nome e as faixas', () => {
    expect(deleteListQuestion('Festa', 12)).toBe('Excluir a lista «Festa» e as 12 faixas dela?')
  })

  it('uma faixa só, no singular', () => {
    expect(deleteListQuestion('Festa', 1)).toBe('Excluir a lista «Festa» e a 1 faixa dela?')
  })

  it('lista vazia não fala de faixas', () => {
    expect(deleteListQuestion('Festa', 0)).toBe('Excluir a lista «Festa»?')
  })
})

describe('listas com som tocando', () => {
  const listByCue = new Map([
    ['a', 'entrada'],
    ['b', 'festa'],
    ['c', 'festa'],
  ])

  it('junta as listas dos disparos vivos, sem repetir', () => {
    expect(playingListsSignature([{ cueId: 'c' }, { cueId: 'b' }, { cueId: 'a' }], listByCue)).toBe('entrada|festa')
  })

  it('sem disparo, ou de faixa que não está no roteiro, fica vazio', () => {
    expect(playingListsSignature([], listByCue)).toBe('')
    expect(playingListsSignature([{ cueId: 'x' }], listByCue)).toBe('')
  })
})

describe('texto da espera na aba de outra lista', () => {
  const view = { listId: 'festa', waitIds: ['w'], targetId: 't', phase: 'count', fireAt: 10_000, seconds: 5, aboveName: 'Hino' } as const

  it('contando: "Toca sozinha em N s"', () => {
    expect(waitTargetText(view, 7_000)).toBe('Toca sozinha em 3 s')
  })

  it('esperando a de cima acabar: cita a música', () => {
    expect(waitTargetText({ ...view, phase: 'end', fireAt: null }, 0)).toBe('Toca 5 s depois que «Hino» acabar')
  })
})
