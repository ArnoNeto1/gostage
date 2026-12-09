import { describe, expect, it } from 'vitest'
import { createCue } from '../src/domain/defaults'
import type { Cue, CueStep, VolumeStep, WaitStep } from '../src/domain/types'
import {
  STEP_NAMES,
  createStepCue,
  groupMembers,
  groupOwners,
  groupShortfallText,
  isStep,
  lineNumber,
  normalizeStep,
  sanitizeStep,
  stepLineText,
  volumeTargetOptions,
} from '../src/domain/steps'

type StepCue = Cue & { step: CueStep }
const song = (id: string, name = id): Cue => createCue({ id, name })
const step = (id: string, s: CueStep): StepCue => createCue({ id, name: STEP_NAMES[s.kind], step: s }) as StepCue
const group = (id: string, count: number): StepCue => step(id, { kind: 'group', count })
const wait = (id: string): StepCue => step(id, { kind: 'wait', seconds: 5, from: 'end' })
const vol = (id: string): StepCue => step(id, { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true })

describe('passos: leitura', () => {
  it('padrões e nomes', () => {
    expect(STEP_NAMES).toEqual({ volume: 'Volume', wait: 'Esperar', group: 'Tocar juntas', photo: 'Foto', slideshow: 'Sequência de fotos' })
    expect(createStepCue('volume')).toMatchObject({
      name: 'Volume',
      step: { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true },
    })
    expect(createStepCue('wait').step).toEqual({ kind: 'wait', seconds: 5, from: 'end' })
    expect(createStepCue('group').step).toEqual({ kind: 'group', count: 2 })
    expect(isStep(song('a'))).toBe(false)
    expect(isStep(wait('w'))).toBe(true)
  })

  it('normalizeStep limita e arredonda', () => {
    expect(normalizeStep({ kind: 'volume', target: '', level: 0.333, seconds: 31, stopAtZero: false })).toEqual({
      kind: 'volume',
      target: null,
      level: 0.35,
      seconds: 30,
      stopAtZero: false,
    })
    expect(normalizeStep({ kind: 'wait', seconds: 0.1, from: 'x' as 'end' })).toEqual({ kind: 'wait', seconds: 0.5, from: 'end' })
    expect(normalizeStep({ kind: 'group', count: 11.6 })).toEqual({ kind: 'group', count: 10 })
    expect(normalizeStep({ kind: 'group', count: 1 })).toEqual({ kind: 'group', count: 2 })
  })

  it('sanitizeStep recusa o que não é passo', () => {
    expect(sanitizeStep({ kind: 'luz' })).toBeUndefined()
    expect(sanitizeStep('x')).toBeUndefined()
    expect(sanitizeStep({ kind: 'wait', seconds: 'a' })).toEqual({ kind: 'wait', seconds: 5, from: 'end' })
    expect(sanitizeStep({ kind: 'wait', seconds: 3, from: 'start' })).toEqual({ kind: 'wait', seconds: 3, from: 'start' })
    expect(sanitizeStep({ kind: 'volume', target: 7 })).toEqual({ kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true })
    expect(sanitizeStep({ kind: 'group' })).toEqual({ kind: 'group', count: 2 })
  })
})

describe('passos: grupo', () => {
  it('N linhas de baixo; Esperar ou outro Tocar juntas encerram antes; Volume entra', () => {
    expect(groupMembers([group('g', 2), song('a'), song('b'), song('c')], 0)).toEqual([1, 2])
    expect(groupMembers([group('g', 3), song('a'), wait('w'), song('b')], 0)).toEqual([1])
    expect(groupMembers([group('g', 2), vol('v'), song('a')], 0)).toEqual([1, 2])
    const nested = [group('g', 2), group('g2', 2), song('a'), song('b')]
    expect(groupMembers(nested, 0)).toEqual([])
    expect(groupMembers(nested, 1)).toEqual([2, 3])
    expect(groupMembers([group('g', 5), song('a'), song('b')], 0)).toEqual([1, 2])
  })

  it('groupOwners liga cada linha de dentro ao cabeçalho', () => {
    const cues = [group('g', 2), song('a'), song('b'), song('c')]
    expect(groupOwners(cues)).toEqual(
      new Map([
        ['a', 'g'],
        ['b', 'g'],
      ]),
    )
  })
})

describe('passos: texto', () => {
  const cues: Cue[] = [song('a'), song('b'), song('c'), song('d'), song('h', 'Hino Nacional')]
  const volume = (p: Partial<VolumeStep> = {}) =>
    step('v', { kind: 'volume', target: null, level: 0.3, seconds: 3, stopAtZero: true, ...p })
  const waitOf = (p: Partial<WaitStep> = {}) => step('w', { kind: 'wait', seconds: 5, from: 'end', ...p })
  const text = (c: StepCue) => stepLineText(c, cues)

  it('lineNumber', () => {
    expect(lineNumber(4)).toBe('05')
    expect(lineNumber(11)).toBe('12')
  })

  it('textos das linhas de passo', () => {
    expect(text(volume({ level: 0.3, seconds: 3, stopAtZero: false }))).toBe('Volume: todas as músicas → 30% em 3 s')
    expect(text(volume({ target: 'h', level: 1, seconds: 2, stopAtZero: false }))).toBe('Volume: 05 Hino Nacional → 100% em 2 s')
    expect(text(volume({ target: 'sumiu', stopAtZero: false }))).toBe('Volume: música apagada → 30% em 3 s')
    expect(text(volume({ level: 0, stopAtZero: true }))).toBe('Volume: todas as músicas → 0% em 3 s e parar')
    expect(text(volume({ level: 0, stopAtZero: false }))).toBe('Volume: todas as músicas → 0% em 3 s, sem parar')
    expect(text(volume({ seconds: 0, stopAtZero: false }))).toBe('Volume: todas as músicas → 30% na hora')
    expect(text(volume({ level: 0, seconds: 0, stopAtZero: true }))).toBe('Volume: todas as músicas → 0% na hora e parar')
    expect(text(volume({ level: 0, seconds: 0, stopAtZero: false }))).toBe('Volume: todas as músicas → 0% na hora, sem parar')
    expect(text(waitOf({ seconds: 5 }))).toBe('Esperar 5 s depois que a de cima acabar')
    expect(text(waitOf({ seconds: 2.5, from: 'start' }))).toBe('Esperar 2,5 s depois que a de cima começar')
  })

  it('Tocar juntas, pelo grupo de verdade', () => {
    const two = [group('g', 2), song('a'), song('b')]
    expect(stepLineText(two[0] as StepCue, two)).toBe('Tocar juntas: as 2 de baixo')
    const one = [group('g', 3), song('a'), wait('w')]
    expect(stepLineText(one[0] as StepCue, one)).toBe('Tocar juntas: só 1 de baixo')
    const none = [group('g', 2), wait('w')]
    expect(stepLineText(none[0] as StepCue, none)).toBe('Tocar juntas: nenhuma linha abaixo')
  })
})

describe('passos: editor', () => {
  it('aviso do grupo curto', () => {
    expect(groupShortfallText(1)).toBe('Só 1: uma Esperar, outro Tocar juntas ou o fim do roteiro encerra o grupo.')
    expect(groupShortfallText(0)).toBe('Só 0: uma Esperar, outro Tocar juntas ou o fim do roteiro encerra o grupo.')
  })

  it('opções do alvo: "Todas as músicas tocando" e só as músicas, no formato "05 Hino Nacional"', () => {
    const cues: Cue[] = [song('a', 'Entrada'), wait('w'), song('c'), vol('v'), song('h', 'Hino Nacional')]
    expect(volumeTargetOptions(cues)).toEqual([
      { id: null, label: 'Todas as músicas tocando' },
      { id: 'a', label: '01 Entrada' },
      { id: 'c', label: '03 c' },
      { id: 'h', label: '05 Hino Nacional' },
    ])
  })
})
