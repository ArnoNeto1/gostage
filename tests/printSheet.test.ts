import { describe, expect, it } from 'vitest'
import { DEFAULT_KEYMAP } from '../src/app/keymap'
import { buildPrintSheet, cueEnters, cueExits, regionDuration, seconds } from '../src/app/printSheet'
import { DEFAULT_SETTINGS, createCue, createPad, createProject } from '../src/domain/defaults'
import { createList } from '../src/domain/lists'
import { createStepCue } from '../src/domain/steps'
import type { AssetMeta } from '../src/domain/types'

const asset = (id: string, duration: number): AssetMeta => ({
  id,
  projectId: 'p',
  name: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  duration,
  createdAt: 0,
  loudness: null,
})

describe('durações na folha', () => {
  it('trecho em m:ss (h:mm:ss acima de 1 h); efeitos com décimos e vírgula; desconhecida vira travessão', () => {
    expect(regionDuration(205)).toBe('3:25')
    expect(regionDuration(3725)).toBe('1:02:05')
    expect(regionDuration(2.5, true)).toBe('0:02,5')
    expect(regionDuration(Number.POSITIVE_INFINITY)).toBe('—')
    expect(regionDuration(0)).toBe('—')
    expect(regionDuration(Number.NaN, true)).toBe('—')
  })

  it('segundos curtos à brasileira', () => {
    expect(seconds(4)).toBe('4 s')
    expect(seconds(1.5)).toBe('1,5 s')
    expect(seconds(0.5)).toBe('0,5 s')
  })
})

describe('como a faixa entra e sai', () => {
  it('entra: Sobrepor, Abaixar as anteriores ou Transição cruzada; com a entrada gradual quando houver', () => {
    expect(cueEnters(createCue())).toBe('Sobrepor')
    expect(cueEnters(createCue({ fadeIn: 1.5 }))).toBe('Sobrepor · Entrada gradual (1,5 s)')
    expect(cueEnters(createCue({ transition: 'fadeOutOthers' }))).toBe('Abaixar as anteriores')
    expect(cueEnters(createCue({ transition: 'fadeOutOthers', fadeIn: 2 }))).toBe(
      'Abaixar as anteriores · Entrada gradual (2 s)',
    )
    // Na transição cruzada vale a duração dela (a entrada gradual não é usada).
    expect(cueEnters(createCue({ transition: 'crossfade', crossfadeDuration: 4, fadeIn: 1 }))).toBe('Transição cruzada (4 s)')
  })

  it('sai: Repetir, Emendar na próxima, Saída gradual no Fim do trecho, ou Até o fim', () => {
    // Repetindo, a faixa não termina: a emenda não vale (como no editor).
    expect(cueExits(createCue({ loop: true, autoFollow: true }), 120, DEFAULT_SETTINGS)).toBe('Repetir (até abaixar)')
    expect(cueExits(createCue({ autoFollow: true, autoFollowSeconds: 6 }), 120, DEFAULT_SETTINGS)).toBe('Emendar na próxima (6 s)')
    expect(cueExits(createCue({ trimOut: 35, fadeOut: 4 }), 120, DEFAULT_SETTINGS)).toBe('Saída gradual (4 s)')
    // Trecho curto: a saída gradual fica na metade dele, como no motor.
    expect(cueExits(createCue({ trimIn: 10, trimOut: 14, fadeOut: 8 }), 120, DEFAULT_SETTINGS)).toBe('Saída gradual (2 s)')
    // Sem Fim do trecho, ou com ele no fim do arquivo: termina sozinha.
    expect(cueExits(createCue({ fadeOut: 3 }), 120, DEFAULT_SETTINGS)).toBe('Até o fim')
    expect(cueExits(createCue({ trimOut: 120, fadeOut: 4 }), 120, DEFAULT_SETTINGS)).toBe('Até o fim')
  })
})

describe('folha do evento', () => {
  it('com a chave do roteiro ligada, a saída mostra os segundos do roteiro (e Repetir continua mandando)', () => {
    const on = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceFollowSeconds: 4.5 }
    expect(cueExits(createCue({ autoFollow: false }), 120, on)).toBe('Emendar na próxima (4,5 s)')
    expect(cueExits(createCue({ loop: true }), 120, on)).toBe('Repetir (até abaixar)')
    const project = createProject('Evento')
    project.settings = on
    project.lists[0] = { ...project.lists[0], sequenceFollow: true, sequenceFollowSeconds: 4.5 }
    project.cues.push(createCue({ name: 'Solta', assetId: 'a1' }))
    expect(buildPrintSheet(project, { a1: asset('a1', 100) }, new Date(2026, 5, 1)).cues[0].exits).toBe('Emendar na próxima (4,5 s)')
  })

  it('cabeçalho, faixas na ordem do roteiro e efeitos por banco e tecla', () => {
    const project = createProject('Formatura 9º ano')
    project.cues.push(
      createCue({
        name: 'Entrada dos formandos',
        tag: 'entrada',
        assetId: 'a1',
        fadeIn: 1.5,
        note: ' Soltar quando o mestre de cerimônias chamar a turma. ',
      }),
      createCue({ name: 'Fundo da chamada', tag: 'fundo', assetId: 'a2', loop: true, transition: 'fadeOutOthers', trimIn: 5, trimOut: 65 }),
      createCue({ name: 'Hino', tag: 'hino' }),
    )
    project.pads.push(
      createPad('B', 0, { name: 'Gongo', assetId: 'p3', mode: 'toggle', loop: true }),
      createPad('A', 11, { name: 'Sino', assetId: 'p2' }),
      createPad('A', 0, { name: 'Aplausos', assetId: 'p1', mode: 'retrigger', trimOut: 2.5 }),
    )
    const assets = { a1: asset('a1', 205), a2: asset('a2', 300), p1: asset('p1', 6), p2: asset('p2', 3.25), p3: asset('p3', 0) }

    const sheet = buildPrintSheet(project, assets, new Date(2026, 11, 3, 14, 32))

    expect(sheet.eventName).toBe('Formatura 9º ano')
    expect(sheet.printedAt).toBe('3 de dezembro de 2026, 14:32')
    expect(sheet.cueCount).toBe('3 faixas')
    // 3:25 + 1:00 do trecho; a faixa sem áudio não tem duração.
    expect(sheet.totalDuration).toBe('4:25')
    expect(sheet.cues).toEqual([
      {
        number: '01',
        name: 'Entrada dos formandos',
        tag: 'Entrada',
        note: 'Soltar quando o mestre de cerimônias chamar a turma.',
        hasAudio: true,
        duration: '3:25',
        enters: 'Sobrepor · Entrada gradual (1,5 s)',
        exits: 'Até o fim',
      },
      {
        number: '02',
        name: 'Fundo da chamada',
        tag: 'Fundo',
        note: '',
        hasAudio: true,
        duration: '1:00',
        enters: 'Abaixar as anteriores',
        exits: 'Repetir (até abaixar)',
      },
      { number: '03', name: 'Hino', tag: 'Hino', note: '', hasAudio: false, duration: '—', enters: 'Sobrepor', exits: 'Até o fim' },
    ])
    expect(sheet.pads).toEqual([
      { bank: 'A', key: '1', name: 'Aplausos', mode: 'Recomeçar', loop: false, hasAudio: true, duration: '0:02,5' },
      { bank: 'A', key: 'W', name: 'Sino', mode: 'Sobrepor', loop: false, hasAudio: true, duration: '0:03,2' },
      { bank: 'B', key: '1', name: 'Gongo', mode: 'Liga-desliga', loop: true, hasAudio: true, duration: '—' },
    ])
  })

  it('efeitos com as teclas trocadas pelo operador: a tecla de agora; sem tecla, travessão', () => {
    const project = createProject('Evento')
    project.pads.push(createPad('A', 0, { name: 'Aplausos' }), createPad('A', 11, { name: 'Sino' }), createPad('B', 0, { name: 'Gongo' }))
    const keymap = {
      ...DEFAULT_KEYMAP,
      'pad:0': { code: 'KeyZ', shift: false, ctrl: false, alt: false },
      'pad:11': null,
    }
    const sheet = buildPrintSheet(project, {}, new Date(2026, 0, 5, 9, 5), keymap)
    expect(sheet.pads.map((pad) => `${pad.bank} ${pad.key}`)).toEqual(['A Z', 'A —', 'B Z'])
    expect(buildPrintSheet(project, {}, new Date(2026, 0, 5, 9, 5)).pads.map((pad) => pad.key)).toEqual(['1', 'W', '1'])
  })

  it('evento vazio ou sem nome: "0 faixas", total zero, sem efeitos; uma faixa só = "1 faixa"', () => {
    const empty = { ...createProject('X'), name: '   ' }
    const sheet = buildPrintSheet(empty, {}, new Date(2026, 0, 5, 9, 5))
    expect(sheet).toEqual({
      eventName: 'Evento sem nome',
      printedAt: '5 de janeiro de 2026, 09:05',
      cueCount: '0 faixas',
      totalDuration: '0:00',
      cues: [],
      pads: [],
    })
    empty.cues.push(createCue({ name: '  ' }))
    const one = buildPrintSheet(empty, {}, new Date(2026, 0, 5, 9, 5))
    expect(one.cueCount).toBe('1 faixa')
    expect(one.cues[0].name).toBe('Sem nome')
  })
})

describe('folha com passos', () => {
  it('linha de Foto imprime o nome do arquivo da foto', () => {
    const project = createProject('Evento')
    project.cues.push(createCue({ name: 'Foto', step: { kind: 'photo', assetId: 'f1' } }))
    const assets = { f1: { ...asset('f1', 0), name: 'foto1.png' } }
    expect(buildPrintSheet(project, assets, new Date(2026, 5, 1)).cues[0].step).toBe('Foto: foto1.png')
  })

  it('folha: passo sai como linha com o texto; "2 faixas" conta só músicas; faixa antes de passo não diz emenda', () => {
    const project = createProject('Evento')
    project.settings = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceFollowSeconds: 4 }
    project.lists[0] = { ...project.lists[0], sequenceFollow: true, sequenceFollowSeconds: 4 }
    project.cues.push(
      createCue({ name: 'Hino', assetId: 'a1' }),
      createCue({ name: 'Espera', ...createStepCue('wait') }),
      createCue({ name: 'Entrada', assetId: 'a2' }),
    )
    const sheet = buildPrintSheet(project, { a1: asset('a1', 100), a2: asset('a2', 60) }, new Date(2026, 5, 1))
    expect(sheet.cueCount).toBe('2 faixas')
    expect(sheet.totalDuration).toBe('2:40')
    expect(sheet.cues[0].exits).toBe('Até o fim')
    expect(sheet.cues[1]).toMatchObject({ number: '02', step: 'Esperar 5 s depois que a de cima acabar' })
    expect(sheet.cues[2].step).toBeUndefined()
    expect(sheet.cues[2].exits).toBe('Emendar na próxima (4 s)')
    project.cues.splice(0, 1)
    project.cues.pop()
    expect(buildPrintSheet(project, {}, new Date(2026, 5, 1)).cueCount).toBe('0 faixas')
  })
})

describe('folha com várias listas', () => {
  it('a faixa da Festa (sequência ligada) emenda; a da Entrada (desligada) não', () => {
    const project = createProject('Evento')
    const festa = createList('Festa', { sequenceFollow: true, sequenceFollowSeconds: 4.5 })
    project.lists.push(festa)
    project.cues.push(
      createCue({ name: 'Entrada 1', assetId: 'a1', listId: project.lists[0].id }),
      createCue({ name: 'Festa 1', assetId: 'a1', listId: festa.id }),
    )
    const rows = buildPrintSheet(project, { a1: asset('a1', 100) }, new Date(2026, 5, 1)).cues
    expect(rows[0].exits).toBe('Até o fim')
    expect(rows[1].exits).toBe('Emendar na próxima (4,5 s)')
  })

  it('folha com 2 listas: duas seções com título, na ordem; com 1 lista, igual a hoje', () => {
    const project = createProject('Evento')
    const festa = createList('Festa')
    project.lists.push(festa)
    project.cues.push(
      createCue({ name: 'Festa 1', assetId: 'a1', listId: festa.id }),
      createCue({ name: 'Entrada 1', assetId: 'a1', listId: project.lists[0].id }),
      createCue({ name: 'Festa 2', assetId: 'a1', listId: festa.id }),
    )
    const sheet = buildPrintSheet(project, { a1: asset('a1', 60) }, new Date(2026, 5, 1))
    expect(sheet.sections?.map((section) => section.title)).toEqual(['Roteiro', 'Festa'])
    expect(sheet.sections?.map((section) => section.cues.map((row) => `${row.number} ${row.name}`))).toEqual([
      ['01 Entrada 1'],
      ['01 Festa 1', '02 Festa 2'],
    ])
    expect(sheet.cueCount).toBe('3 faixas')
    expect(sheet.totalDuration).toBe('3:00')
    expect(sheet.cues.map((row) => row.name)).toEqual(['Entrada 1', 'Festa 1', 'Festa 2'])

    project.lists.pop()
    project.cues = project.cues.filter((cue) => cue.listId !== festa.id)
    const one = buildPrintSheet(project, { a1: asset('a1', 60) }, new Date(2026, 5, 1))
    expect(one.sections).toBeUndefined()
    expect(one.cues.map((row) => row.name)).toEqual(['Entrada 1'])
  })
})
