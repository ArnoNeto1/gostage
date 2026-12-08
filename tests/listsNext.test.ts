import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue } from '../src/domain/defaults'
import { followCueOf } from '../src/domain/lists'
import type { AssetMeta, Cue, CueList } from '../src/domain/types'
import { rhythmTargets } from '../src/services/rhythmQueue'

// A "próxima" de uma faixa para a fila de ritmo e para a checagem: a mesma da emenda (a linha de baixo da
// própria lista ou, no recomeçar, a primeira música), não a vizinha no evento inteiro.

const list = (id: string, extra: Partial<CueList> = {}): CueList => ({
  id, name: id, sequenceFollow: true, sequenceFollowSeconds: 6, sequenceSmartFollow: true, loop: false, ...extra,
})
const cue = (id: string, listId: string, extra: Partial<Cue> = {}): Cue =>
  createCue({ id, name: id, assetId: `a-${id}`, listId, ...extra })
const assets = (cues: readonly Cue[]): Record<string, AssetMeta> =>
  Object.fromEntries(cues.map((c) => [c.assetId, { id: c.assetId } as AssetMeta]))

describe('followCueOf', () => {
  it('listas entrelaçadas: a próxima é a da própria lista; no fim sem recomeçar, nenhuma', () => {
    const all = [cue('f1', 'festa'), cue('e1', 'entrada'), cue('f2', 'festa')]
    const lists = [list('entrada'), list('festa')]
    expect(followCueOf(all, all[0], lists)?.id).toBe('f2')
    expect(followCueOf(all, all[2], lists)).toBeUndefined()
  })

  it('recomeçar: a última vai à primeira música com áudio da lista', () => {
    const all = [cue('f0', 'festa', { assetId: null }), cue('f1', 'festa'), cue('e1', 'entrada'), cue('f2', 'festa')]
    expect(followCueOf(all, all[3], [list('entrada'), list('festa', { loop: true })])?.id).toBe('f1')
  })

  it('sem listas (ajustes do evento): a linha de baixo da mesma lista', () => {
    const all = [cue('a', 'principal'), cue('b', 'principal')]
    expect(followCueOf(all, all[0])?.id).toBe('b')
  })
})

describe('fila de ritmo com várias listas', () => {
  it('a próxima entra pela lista dela (não a vizinha do evento), e a primeira entra pelo recomeçar', () => {
    const smart = { autoFollow: true }
    const all = [cue('f1', 'festa', smart), cue('e1', 'entrada'), cue('f2', 'festa', smart), cue('e2', 'entrada'), cue('f3', 'festa')]
    const lists = [list('entrada', { sequenceFollow: false }), list('festa', { loop: true })]
    expect(rhythmTargets(all, assets(all), lists)).toEqual(['a-f1', 'a-f2', 'a-f3'])
  })

  it('os ajustes do evento (uma lista) continuam como antes', () => {
    const all = [cue('a', 'principal', { autoFollow: true, smartFollow: true }), cue('b', 'principal')]
    expect(rhythmTargets(all, assets(all), DEFAULT_SETTINGS)).toEqual(['a-a', 'a-b'])
  })
})
