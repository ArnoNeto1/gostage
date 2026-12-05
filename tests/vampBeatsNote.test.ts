import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue } from '../src/domain/defaults'
import type { AssetMeta } from '../src/domain/types'
import { vampBeatsPending, vampRhythmRequest } from '../src/services/rhythmQueue'

const asset = (rhythm?: AssetMeta['rhythm']): AssetMeta => ({ id: 'a1', duration: 60, rhythm }) as unknown as AssetMeta
const idle = { failed: {}, unavailable: null }

describe('aviso "Analisando as batidas…" do Repetir trecho', () => {
  const cue = createCue({ assetId: 'a1', vamp: true, vampStart: 10, vampEnd: 20 })
  const request = vampRhythmRequest(cue, asset(), DEFAULT_SETTINGS)

  it('aparece com o trecho ligado, sem ritmo e a análise na fila ou rodando', () => {
    expect(request).toBe('a1')
    expect(vampBeatsPending(request, idle)).toBe(true) // na fila ou rodando: o aviso é o mesmo
  })

  it('não aparece com o trecho desligado nem com o ritmo já pronto', () => {
    const off = vampRhythmRequest({ ...cue, vamp: false }, asset(), DEFAULT_SETTINGS)
    expect(vampBeatsPending(off, idle)).toBe(false)
    const done = vampRhythmRequest(cue, asset({ status: 'analyzed' } as never), DEFAULT_SETTINGS)
    expect(vampBeatsPending(done, idle)).toBe(false)
  })

  it('não aparece quando a análise não vai rodar (falhou ou não existe neste computador)', () => {
    expect(vampBeatsPending(request, { ...idle, failed: { a1: true } })).toBe(false)
    expect(vampBeatsPending(request, { ...idle, unavailable: 'Disponível no app de Windows' })).toBe(false)
  })
})
