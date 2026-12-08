import { describe, expect, it } from 'vitest'
import type { RemoteState } from '../src/remote/protocol'
import { remoteView } from '../src/remote/view'

const HOST = 1_000_000

function state(over: Partial<RemoteState> = {}): RemoteState {
  return {
    v: 1,
    ready: true,
    go: { action: 'TOCAR', caption: 'Próxima: faixa 02 de 5', enabled: true },
    playing: { name: 'Entrada', number: '01', remaining: 75 },
    wait: null,
    lower: 'lower',
    lowerEnabled: true,
    mic: 'off',
    hostTime: HOST,
    ...over,
  }
}

type Input = Parameters<typeof remoteView>[0]
const view = (over: Partial<Input> = {}) =>
  remoteView({ conn: 'open', page: true, state: state(), offset: 0, now: HOST, last: null, ...over })

describe('remoteView', () => {
  it('sem conexão: faixa vermelha e tudo desativado', () => {
    const v = view({ conn: 'closed' })
    expect(v.banner).toBe('Sem conexão')
    expect([v.goEnabled, v.lowerEnabled, v.panicEnabled]).toEqual([false, false, false])
  })

  it('conectando: tudo desativado', () => {
    const v = view({ conn: 'connecting', state: null })
    expect(v.banner).toBe('Conectando…')
    expect(v.goEnabled).toBe(false)
  })

  it('página do app fora do ar: Reconectando… e tudo desativado', () => {
    const v = view({ page: false })
    expect(v.banner).toBe('Reconectando…')
    expect([v.goEnabled, v.lowerEnabled, v.panicEnabled]).toEqual([false, false, false])
  })

  it('página fora do ar e sem estado ainda: Reconectando…', () => {
    const v = view({ page: false, state: null })
    expect(v.banner).toBe('Reconectando…')
    expect(v.goEnabled).toBe(false)
  })

  it('aberta e sem estado ainda: desativado', () => {
    const v = view({ state: null })
    expect(v.goEnabled).toBe(false)
    expect(v.banner).toBe('Conectando…')
  })

  it('tudo certo: sem faixa e botões ativos', () => {
    const v = view()
    expect(v.banner).toBeNull()
    expect([v.goEnabled, v.lowerEnabled, v.panicEnabled]).toEqual([true, true, true])
    expect(v.goLabel).toBe('TOCAR')
    expect(v.next).toBe('Próxima: faixa 02 de 5')
    expect(v.playing).toBe('01 · Entrada')
  })

  it('fim do roteiro vira fim da lista e apaga o TOCAR', () => {
    const v = view({ state: state({ go: { action: 'TOCAR', caption: 'Fim do roteiro', enabled: false } }) })
    expect(v.goEnabled).toBe(false)
    expect(v.next).toBe('Fim da lista')
  })

  it('com nome da lista, só a palavra muda', () => {
    const v = view({ state: state({ go: { action: 'TOCAR', caption: 'Baile · Fim do roteiro', enabled: false } }) })
    expect(v.next).toBe('Baile · Fim da lista')
  })

  it('lista vazia', () => {
    const v = view({ state: state({ go: { action: 'TOCAR', caption: 'Roteiro vazio', enabled: false } }) })
    expect(v.next).toBe('Lista vazia')
  })

  it('rótulo do botão de baixo', () => {
    expect(view({ state: state({ lower: 'raise' }) }).lowerLabel).toBe('SUBIR')
    expect(view().lowerLabel).toBe('ABAIXAR')
  })

  it('lowerEnabled do estado manda', () => {
    expect(view({ state: state({ lowerEnabled: false }) }).lowerEnabled).toBe(false)
  })

  it('rótulos do microfone', () => {
    const mic = (m: RemoteState['mic']) => view({ state: state({ mic: m }) })
    expect(mic('auto').micLabel).toBe('Automático (voz)')
    expect(mic('held').micLabel).toBe('Voz segurada')
    expect(mic('on').micLabel).toBe('MICROFONE ligado')
    expect(mic('off').micLabel).toBe('MICROFONE')
    expect([mic('on').micOn, mic('auto').micOn, mic('held').micOn, mic('off').micOn]).toEqual([true, true, true, false])
  })

  it('tempo que falta é contado aqui, com o ajuste do relógio', () => {
    expect(view({ now: HOST + 5000 }).remaining).toBe('1:10')
    expect(view({ now: HOST + 1000, offset: 4000 }).remaining).toBe('1:10')
  })

  it('tempo que falta não passa de zero e some se desconhecido', () => {
    expect(view({ now: HOST + 999_000 }).remaining).toBe('0:00')
    expect(view({ state: state({ playing: { name: 'A', number: '1', remaining: null } }) }).remaining).toBeNull()
    expect(view({ state: state({ playing: null }) }).remaining).toBeNull()
    expect(view({ state: state({ playing: null }) }).playing).toBeNull()
  })

  it('Esperar correndo mostra a contagem', () => {
    const v = view({ state: state({ wait: { until: HOST + 12_000 } }), now: HOST + 2000 })
    expect(v.wait).toBe('Esperando 0:10')
    expect(view().wait).toBeNull()
  })

  it('o resultado do último toque vira aviso', () => {
    const notice = (status: NonNullable<Input['last']>['status']) => view({ last: { id: 'a', status } }).notice
    expect(notice('notSent')).toBe('Não enviado')
    expect(notice('late')).toBe('Não enviado')
    expect(notice('unavailable')).toBe('Não enviado')
    expect(notice('unconfirmed')).toBe('Não confirmado, confira o som')
    expect(notice('refused')).toBeNull()
    expect(notice('ok')).toBeNull()
    expect(notice('sent')).toBeNull()
    expect(view().notice).toBeNull()
  })
})
