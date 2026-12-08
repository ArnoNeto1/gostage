import { describe, expect, it } from 'vitest'
import { goButtonText, waitLineText, waitTargetText } from '../src/components/cues/liveText'
import type { PendingWaitView } from '../src/store/stepStore'

// Textos da espera à vista (Esperar e a linha que toca sozinha) e a legenda do TOCAR com passo.

const counting = (fireAt: number): PendingWaitView => ({
  listId: 'principal',
  waitIds: ['w'],
  targetId: 't',
  phase: 'count',
  fireAt,
  seconds: 5,
  aboveName: 'Hino',
})
const ending: PendingWaitView = { listId: 'principal', waitIds: ['w'], targetId: 't', phase: 'end', fireAt: null, seconds: 5, aboveName: 'Hino' }

describe('textos da espera pendente', () => {
  it('waitTargetText: contando com 2,1 s faltando = "Toca sozinha em 3 s"; fase end = "Toca 5 s depois que «Hino» acabar"', () => {
    expect(waitTargetText(counting(12_100), 10_000)).toBe('Toca sozinha em 3 s')
    expect(waitTargetText(ending, 10_000)).toBe('Toca 5 s depois que «Hino» acabar')
    expect(waitTargetText({ ...ending, seconds: 2.5 }, 0)).toBe('Toca 2,5 s depois que «Hino» acabar')
  })

  it('waitLineText: "Esperando: faltam 3 s" e "Espera «Hino» acabar"; nunca negativo', () => {
    expect(waitLineText(counting(12_100), 10_000)).toBe('Esperando: faltam 3 s')
    expect(waitLineText(ending, 10_000)).toBe('Espera «Hino» acabar')
    expect(waitLineText(counting(9_000), 10_000)).toBe('Esperando: faltam 0 s')
    expect(waitTargetText(counting(9_000), 10_000)).toBe('Toca sozinha em 0 s')
  })

  it('goButtonText de passo: "Próxima: passo 02 de 14"', () => {
    const state = { ready: true, hasCue: true, index: 1, total: 14, vamp: 'off' as const }
    expect(goButtonText({ ...state, kind: 'step' }).caption).toBe('Próxima: passo 02 de 14')
    expect(goButtonText({ ...state, kind: 'music' }).caption).toBe('Próxima: faixa 02 de 14')
  })
})
