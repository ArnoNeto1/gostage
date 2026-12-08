import { describe, expect, it } from 'vitest'
import type { ChannelInfo } from '../src/audio/types'
import { channelsOfList, latestRepeating, liveVampState } from '../src/app/vampLive'
import { countdownSlot, goButtonText, vampBadge, type GoButtonState } from '../src/components/cues/liveText'

// Repetir trecho ao vivo: o que o TOCAR mostra em cada estado (repetindo, saindo, normal), o selo da faixa
// com trecho e "repetindo trecho" no lugar do contador. Quem o TOCAR tira da repetição: tests/vampGo.test.ts.

const channel = (id: string, vamp: ChannelInfo['vamp'], extra: Partial<ChannelInfo> = {}): ChannelInfo => ({
  id,
  cueId: `cue-${id}`,
  name: id,
  status: 'playing',
  loop: false,
  volume: 1,
  startedAt: 1,
  vamp,
  lowered: null,
  ...extra,
})

describe('estado do Repetir trecho no ao vivo (o que o TOCAR mostra)', () => {
  it('nada tocando, ou só faixas sem trecho: off', () => {
    expect(liveVampState([])).toBe('off')
    expect(liveVampState([channel('a', 'off')])).toBe('off')
  })

  it('uma faixa repetindo: repeating; saindo: exiting; as duas juntas: repeating (o TOCAR seguinte tira a outra)', () => {
    expect(liveVampState([channel('a', 'repeating')])).toBe('repeating')
    expect(liveVampState([channel('a', 'exiting')])).toBe('exiting')
    expect(liveVampState([channel('a', 'exiting'), channel('b', 'repeating')])).toBe('repeating')
  })

  it('só conta a faixa que se ouve: pausada (pelo operador ou pelo Abaixar) ou muda pelo Abaixar fica de fora; no fundo, conta', () => {
    expect(liveVampState([channel('a', 'repeating', { status: 'paused' })])).toBe('off')
    expect(liveVampState([channel('a', 'repeating', { lowered: 'mudo' })])).toBe('off')
    expect(liveVampState([channel('a', 'repeating', { lowered: 'pausa' })])).toBe('off') // ainda descendo
    expect(liveVampState([channel('a', 'repeating', { lowered: 'pausa', status: 'paused' })])).toBe('off')
    expect(liveVampState([channel('a', 'repeating', { lowered: 'fundo' })])).toBe('repeating')
    expect(liveVampState([channel('a', 'exiting', { lowered: 'mudo' })])).toBe('off')
    expect(liveVampState([channel('a', 'exiting', { status: 'paused' })])).toBe('off')
    expect(liveVampState([channel('a', 'exiting', { lowered: 'fundo' })])).toBe('exiting')
    expect(latestRepeating([channel('a', 'repeating', { lowered: 'mudo', startedAt: 2 }), channel('b', 'repeating', { lowered: 'fundo' })])?.id).toBe('b')
  })

  it('a prévia do editor ("Ouvir a volta") e os canais que já estão parando ficam de fora', () => {
    expect(liveVampState([channel('a', 'repeating', { cueId: 'preview:x' })])).toBe('off')
    expect(liveVampState([channel('a', 'repeating', { status: 'stopping' })])).toBe('off')
    expect(liveVampState([channel('a', 'exiting', { status: 'ended' })])).toBe('off')
    expect(liveVampState([channel('a', 'exiting', { cueId: 'preview:x' })])).toBe('off')
  })

  it('o canal que o TOCAR tira da repetição: o mais recente, sem a prévia', () => {
    const older = channel('a', 'repeating', { startedAt: 1 })
    const newer = channel('b', 'repeating', { startedAt: 2 })
    const preview = channel('p', 'repeating', { startedAt: 3, cueId: 'preview:x' })
    expect(latestRepeating([older, newer, preview])).toBe(newer)
    expect(latestRepeating([channel('a', 'exiting')])).toBeNull()
  })
})

describe('texto do botão TOCAR', () => {
  const normal: GoButtonState = { ready: true, hasCue: true, index: 2, total: 10, vamp: 'off' }

  it('normal: TOCAR e a próxima faixa', () => {
    expect(goButtonText(normal)).toEqual({ action: 'TOCAR', caption: 'Próxima: faixa 03 de 10', enabled: true })
    expect(goButtonText({ ...normal, hasCue: false, index: -1 })).toEqual({ action: 'TOCAR', caption: 'Fim do roteiro', enabled: false })
    expect(goButtonText({ ...normal, hasCue: false, index: -1, total: 0 })).toEqual({ action: 'TOCAR', caption: 'Roteiro vazio', enabled: false })
  })

  it('áudio desligado: pede para ativar, desligado', () => {
    expect(goButtonText({ ...normal, ready: false })).toEqual({ action: 'TOCAR', caption: 'Ative o áudio para começar', enabled: false })
  })

  it('com uma faixa repetindo o trecho: SAIR DA REPETIÇÃO, ligado mesmo no fim do roteiro', () => {
    expect(goButtonText({ ...normal, vamp: 'repeating' })).toEqual({
      action: 'SAIR DA REPETIÇÃO',
      caption: 'Próxima: faixa 03 de 10',
      enabled: true,
    })
    expect(goButtonText({ ...normal, hasCue: false, index: -1, vamp: 'repeating' })).toEqual({
      action: 'SAIR DA REPETIÇÃO',
      caption: 'Fim do roteiro',
      enabled: true,
    })
  })

  it('saindo (depois do TOCAR): "Saindo no fim do trecho…"; o TOCAR seguinte toca a próxima', () => {
    expect(goButtonText({ ...normal, vamp: 'exiting' })).toEqual({ action: 'TOCAR', caption: 'Saindo no fim do trecho…', enabled: true })
    expect(goButtonText({ ...normal, hasCue: false, index: -1, vamp: 'exiting' })).toEqual({
      action: 'TOCAR',
      caption: 'Saindo no fim do trecho…',
      enabled: false,
    })
  })

  it('depois da saída: volta ao normal', () => {
    expect(goButtonText({ ...normal, vamp: 'off' })).toEqual(goButtonText(normal))
  })

  it('a legenda segue a mesma regra do TOCAR: repetindo muda ou pausada, o normal; no fundo, SAIR DA REPETIÇÃO e "Saindo…"', () => {
    const text = (ch: ChannelInfo) => goButtonText({ ...normal, vamp: liveVampState([ch]) })
    expect(text(channel('a', 'repeating', { lowered: 'mudo' }))).toEqual(goButtonText(normal))
    expect(text(channel('a', 'repeating', { lowered: 'pausa', status: 'paused' }))).toEqual(goButtonText(normal))
    expect(text(channel('a', 'repeating', { status: 'paused' }))).toEqual(goButtonText(normal))
    expect(text(channel('a', 'exiting', { lowered: 'mudo' }))).toEqual(goButtonText(normal))
    expect(text(channel('a', 'repeating', { lowered: 'fundo' }))).toMatchObject({ action: 'SAIR DA REPETIÇÃO' })
    expect(text(channel('a', 'exiting', { lowered: 'fundo' }))).toMatchObject({ action: 'TOCAR', caption: 'Saindo no fim do trecho…' })
  })
})

describe('linha do roteiro', () => {
  it('selo "Trecho" só nas faixas com trecho', () => {
    expect(vampBadge({ vamp: true })).toBe('Trecho')
    expect(vampBadge({ vamp: false })).toBeNull()
  })

  it('no lugar do contador: "repetindo trecho" durante a repetição; saindo ou sem trecho, o contador volta', () => {
    expect(countdownSlot(channel('a', 'repeating'))).toBe('repetindo trecho')
    expect(countdownSlot(channel('a', 'exiting'))).toBeNull()
    expect(countdownSlot(channel('a', 'off'))).toBeNull()
    expect(countdownSlot(null)).toBeNull()
  })
})

describe('várias listas: o TOCAR da aba aberta só enxerga as faixas dela', () => {
  const cues = [
    { id: 'cue-p', listId: 'pausa' },
    { id: 'cue-e', listId: 'entrada' },
  ]

  it('a Pausa repete com a Entrada aberta: o botão da Entrada não mostra a repetição', () => {
    const all = [channel('p', 'repeating'), channel('e', 'off')]
    expect(liveVampState(channelsOfList(all, cues, 'entrada'))).toBe('off')
    expect(liveVampState(channelsOfList(all, cues, 'pausa'))).toBe('repeating')
  })

  it('faixa que saiu do evento conta para qualquer aba (alguém precisa poder tirá-la da repetição)', () => {
    expect(channelsOfList([channel('x', 'repeating')], cues, 'entrada').map((ch) => ch.id)).toEqual(['x'])
  })
})
