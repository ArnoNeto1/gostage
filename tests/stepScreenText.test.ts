import { describe, expect, it } from 'vitest'
import { createCue } from '../src/domain/defaults'
import { STEP_NAMES, stepLineText } from '../src/domain/steps'
import type { Cue, CueStep } from '../src/domain/types'

type StepCue = Cue & { step: CueStep }
const row = (s: CueStep): StepCue => createCue({ id: 'x', name: STEP_NAMES[s.kind], step: s }) as StepCue
const names: Record<string, string> = { p1: 'palco.jpg' }
const nameOf = (id: string): string | undefined => names[id]

describe('telão: texto das linhas de foto e sequência', () => {
  it('foto mostra o nome do arquivo', () => {
    expect(stepLineText(row({ kind: 'photo', assetId: 'p1' }), [], nameOf)).toBe('Foto: palco.jpg')
  })

  it('foto sem escolha diz nenhuma', () => {
    expect(stepLineText(row({ kind: 'photo', assetId: null }), [], nameOf)).toBe('Foto: nenhuma')
  })

  it('foto cujo arquivo sumiu não quebra', () => {
    expect(stepLineText(row({ kind: 'photo', assetId: 'sumiu' }), [], nameOf)).toBe('Foto: nenhuma')
  })

  it('sequência: quantidade de fotos e segundos de cada', () => {
    expect(stepLineText(row({ kind: 'slideshow', assetIds: ['a', 'b', 'c'], seconds: 5 }), [])).toBe('Sequência: 3 fotos · 5 s cada')
    expect(stepLineText(row({ kind: 'slideshow', assetIds: ['a', 'b'], seconds: 12 }), [])).toBe('Sequência: 2 fotos · 12 s cada')
  })

  it('sequência de 1 foto e vazia', () => {
    expect(stepLineText(row({ kind: 'slideshow', assetIds: ['a'], seconds: 5 }), [])).toBe('Sequência: 1 foto · 5 s cada')
    expect(stepLineText(row({ kind: 'slideshow', assetIds: [], seconds: 5 }), [])).toBe('Sequência: nenhuma foto')
  })
})
