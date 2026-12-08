import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue, createPad, createProject } from '../src/domain/defaults'
import type { EqBands } from '../src/domain/types'
import {
  AUDIO_ACCEPT_ATTR,
  clamp,
  guessAudioMime,
  isAcceptedAudioFile,
  isFlatEq,
  isVideoFile,
  normalizeCue,
  normalizeEq,
  normalizePad,
  normalizeSettings,
  sameEq,
  sanitizeCue,
  sanitizeEq,
  sanitizeLoudness,
  sanitizePad,
  sanitizeProject,
  sanitizeSettings,
} from '../src/domain/validation'

describe('arquivos de áudio', () => {
  it('aceita pelas extensões conhecidas (maiúsculas também) ou pelo MIME audio/*', () => {
    expect(isAcceptedAudioFile({ name: 'Hino.MP3', type: '' })).toBe(true)
    expect(isAcceptedAudioFile({ name: 'entrada.m4a', type: '' })).toBe(true)
    expect(isAcceptedAudioFile({ name: 'sem-extensao', type: 'audio/x-custom' })).toBe(true)
    expect(isAcceptedAudioFile({ name: 'roteiro.pdf', type: 'application/pdf' })).toBe(false)
  })

  it('aceita vídeo MP4, M4V e MOV (só o som entra); outros vídeos e o resto, não', () => {
    for (const name of ['Formatura.mp4', 'CLIPE.MP4', 'homenagem.m4v', 'iPhone.MOV', 'a.b.mov']) {
      expect(isAcceptedAudioFile({ name, type: '' }), name).toBe(true)
      expect(isVideoFile({ name, type: '' }), name).toBe(true)
    }
    // Sem extensão conhecida, vale o MIME do vídeo.
    expect(isVideoFile({ name: 'video-sem-extensao', type: 'video/mp4' })).toBe(true)
    expect(isVideoFile({ name: 'clipe', type: 'video/quicktime' })).toBe(true)
    for (const [name, type] of [
      ['filme.avi', 'video/x-msvideo'],
      ['filme.mkv', 'video/x-matroska'],
      ['filme.wmv', 'video/x-ms-wmv'],
      ['sem-extensao', 'video/x-msvideo'],
      ['foto.jpg', 'image/jpeg'],
      ['mp4', ''],
    ] as const) {
      expect(isAcceptedAudioFile({ name, type }), name).toBe(false)
      expect(isVideoFile({ name, type }), name).toBe(false)
    }
  })

  it('áudio continua áudio (guardado como está), mesmo se o sistema disser que é vídeo', () => {
    expect(isVideoFile({ name: 'entrada.m4a', type: 'video/mp4' })).toBe(false)
    expect(isVideoFile({ name: 'gravacao.webm', type: 'video/webm' })).toBe(false)
    expect(isAcceptedAudioFile({ name: 'entrada.m4a', type: 'video/mp4' })).toBe(true)
  })

  it('o seletor de arquivo mostra os áudios e os três vídeos, sem abrir para todo vídeo', () => {
    const accept = AUDIO_ACCEPT_ATTR.split(',')
    expect(accept).toEqual(expect.arrayContaining(['audio/*', '.mp3', '.wav', '.mp4', '.m4v', '.mov']))
    expect(accept).not.toContain('video/*')
  })

  it('deduz o MIME pela extensão', () => {
    expect(guessAudioMime('a.m4a')).toBe('audio/mp4')
    expect(guessAudioMime('b.MP3')).toBe('audio/mpeg')
    expect(guessAudioMime('c.xyz')).toBe('application/octet-stream')
  })
})

describe('normalização', () => {
  it('clamp trata NaN como o mínimo', () => {
    expect(clamp(5, 0, 1)).toBe(1)
    expect(clamp(-1, 0, 1)).toBe(0)
    expect(clamp(Number.NaN, 0.5, 8)).toBe(0.5)
  })

  it('cue: limites de volume (0–150%) e fades (in 0–5 s, out 0,5–8 s)', () => {
    const cue = normalizeCue(createCue({ volume: 3, fadeIn: 9, fadeOut: 0 }))
    expect(cue.volume).toBe(1.5)
    expect(cue.fadeIn).toBe(5)
    expect(cue.fadeOut).toBe(0.5)
  })

  it('cue: Trim Out inválido (≤ Trim In) vira "até o fim"; Trim In negativo vira 0', () => {
    expect(normalizeCue(createCue({ trimIn: 30, trimOut: 20 })).trimOut).toBeNull()
    expect(normalizeCue(createCue({ trimIn: 30, trimOut: 30.05 })).trimOut).toBeNull()
    expect(normalizeCue(createCue({ trimIn: -4 })).trimIn).toBe(0)
    expect(normalizeCue(createCue({ trimIn: 5, trimOut: 60 })).trimOut).toBe(60)
  })

  it('trecho de exatamente 0,1 s vale, mesmo com décimos inexatos em ponto flutuante (0,2 + 0,1 > 0,3)', () => {
    expect(normalizeCue(createCue({ trimIn: 0.2, trimOut: 0.3 })).trimOut).toBe(0.3)
    expect(normalizePad(createPad('A', 0, { trimIn: 2.9, trimOut: 3 })).trimOut).toBe(3)
    expect(normalizeCue(createCue({ trimIn: 0.2, trimOut: 0.29 })).trimOut).toBeNull()
  })

  it('cue: emenda na próxima entre 1 e 12 s; evento antigo (sem o campo) não emenda', () => {
    expect(normalizeCue(createCue({ autoFollowSeconds: 30 })).autoFollowSeconds).toBe(12)
    expect(normalizeCue(createCue({ autoFollowSeconds: 0 })).autoFollowSeconds).toBe(1)
    const antigo = sanitizeProject({ id: 'p1', name: 'Formatura', cues: [{ id: 'c1', name: 'Entrada' }] })
    expect(antigo?.cues[0]).toMatchObject({ autoFollow: false, autoFollowSeconds: 6 })
  })

  it('cue: Troca inteligente nasce desligada; evento antigo (sem o campo) abre com ela desligada', () => {
    expect(createCue().smartFollow).toBe(false)
    const antigo = sanitizeProject({ id: 'p1', name: 'Formatura', cues: [{ id: 'c1', name: 'Entrada', autoFollow: true }] })
    expect(antigo?.cues[0]).toMatchObject({ autoFollow: true, smartFollow: false })
    const novo = sanitizeProject({ id: 'p1', name: 'Formatura', cues: [{ id: 'c1', name: 'Entrada', autoFollow: true, smartFollow: true }] })
    expect(novo?.cues[0].smartFollow).toBe(true)
    expect(normalizeCue(createCue({ smartFollow: true })).smartFollow).toBe(true)
    expect(normalizeCue({ ...createCue(), smartFollow: 'sim' as unknown as boolean }).smartFollow).toBe(false)
  })

  it('efeito: corte como nas faixas — Fim inválido (≤ Começo) vira "até o fim"; Começo negativo vira 0', () => {
    expect(createPad('A', 0)).toMatchObject({ trimIn: 0, trimOut: null })
    expect(normalizePad(createPad('A', 0, { trimIn: 3, trimOut: 2 })).trimOut).toBeNull()
    expect(normalizePad(createPad('A', 0, { trimIn: 3, trimOut: 3.05 })).trimOut).toBeNull()
    expect(normalizePad(createPad('A', 0, { trimOut: Number.NaN })).trimOut).toBeNull()
    expect(normalizePad(createPad('A', 0, { trimIn: -1 })).trimIn).toBe(0)
    expect(normalizePad(createPad('A', 0, { trimIn: Number.POSITIVE_INFINITY })).trimIn).toBe(0)
    expect(normalizePad(createPad('A', 0, { trimIn: 0.5, trimOut: 2.5 }))).toMatchObject({ trimIn: 0.5, trimOut: 2.5 })
  })

  it('settings: ducking entre 0 e 100%', () => {
    const settings = normalizeSettings({ ...createProject('x').settings, duckLevel: 5, masterVolume: -1 })
    expect(settings.duckLevel).toBe(1)
    expect(settings.masterVolume).toBe(0)
  })
})

describe('sanitizeProject (dados vindos do banco ou de um backup)', () => {
  it('rejeita o que não é projeto ou é de versão futura', () => {
    expect(sanitizeProject(null)).toBeNull()
    expect(sanitizeProject('texto')).toBeNull()
    expect(sanitizeProject({ name: 'sem id' })).toBeNull()
    expect(sanitizeProject({ id: 'p1', schemaVersion: 2 })).toBeNull()
  })

  it('projeto válido passa intacto', () => {
    const project = createProject('Formatura 9º Ano')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1', trimIn: 4, trimOut: 90, loop: true }))
    project.pads.push(createPad('B', 2, { name: 'Sino', assetId: 'a2', trimIn: 0.5, trimOut: 2, loop: true, mode: 'toggle' }))
    expect(sanitizeProject(structuredClone(project))).toEqual(project)
  })

  it('evento com várias listas passa intacto (listas e listId das faixas)', () => {
    const project = createProject('Formatura')
    project.lists.push({ id: 'festa', name: 'Festa', sequenceFollow: true, sequenceFollowSeconds: 5, sequenceSmartFollow: false, loop: true })
    project.cues.push(createCue({ name: 'Valsa', listId: 'festa' }), createCue({ name: 'Entrada' }))
    expect(sanitizeProject(structuredClone(project))).toEqual(project)
  })

  it('efeito de evento antigo (sem os campos de corte) abre sem corte', () => {
    const antigo = sanitizeProject({ id: 'p1', name: 'Formatura', pads: [{ id: 'd1', bank: 'A', slot: 0, name: 'Sino' }] })
    expect(antigo?.pads[0]).toMatchObject({ id: 'd1', name: 'Sino', trimIn: 0, trimOut: null })
  })

  it('efeito: corte inválido vindo de fora recebe padrão', () => {
    expect(sanitizePad({ id: 'd1', bank: 'A', slot: 1, trimIn: 'meio', trimOut: 'fim' })).toMatchObject({ trimIn: 0, trimOut: null })
    expect(sanitizePad({ id: 'd2', bank: 'A', slot: 2, trimIn: -3, trimOut: null })).toMatchObject({ trimIn: 0, trimOut: null })
    expect(sanitizePad({ id: 'd3', bank: 'A', slot: 3, trimIn: 1.2, trimOut: 0.4 })).toMatchObject({ trimIn: 1.2, trimOut: null })
    expect(sanitizePad({ id: 'd4', bank: 'A', slot: 4, trimIn: 0.5, trimOut: 2 })).toMatchObject({ trimIn: 0.5, trimOut: 2 })
  })

  it('campos inválidos recebem padrões; duplicados e pads fora do banco somem', () => {
    const result = sanitizeProject({
      id: 'p1',
      name: '   ',
      cues: [
        { id: 'c1', name: 'Hino', tag: 'inexistente', transition: 'teleporte', volume: 'alto', trimOut: 'fim' },
        { id: 'c1', name: 'duplicada' },
        42,
      ],
      pads: [
        { id: 'd1', bank: 'A', slot: 0, mode: 'xpto' },
        { id: 'd2', bank: 'A', slot: 0 },
        { id: 'd3', bank: 'B', slot: 12 },
        { id: 'd4', bank: 'Z', slot: 3 },
      ],
      settings: { duckLevel: 'muito' },
    })
    expect(result).not.toBeNull()
    expect(result?.name).toBe('Evento sem nome')
    expect(result?.cues).toHaveLength(1)
    expect(result?.cues[0]).toMatchObject({ id: 'c1', name: 'Hino', tag: 'outro', transition: 'overlap', volume: 1, trimOut: null })
    expect(result?.pads.map((p) => p.id)).toEqual(['d1', 'd4'])
    expect(result?.pads[0].mode).toBe('overlap')
    expect(result?.pads[1].bank).toBe('A')
    expect(result?.settings.duckLevel).toBe(0.18)
  })
})

describe('nivelar o volume das músicas (campos novos)', () => {
  it('evento novo nasce nivelando e continua assim ao ser relido do banco ou de uma cópia', () => {
    expect(DEFAULT_SETTINGS.levelMusic).toBe(true)
    expect(createProject('x').settings.levelMusic).toBe(true)
    expect(sanitizeProject(structuredClone(createProject('Novo')))?.settings.levelMusic).toBe(true)
    expect(sanitizeSettings({ levelMusic: true }).levelMusic).toBe(true)
  })

  it('evento da 0.2.0 (sem o campo) ou valor estranho abre DESLIGADO: o equilíbrio do ensaio não muda sozinho', () => {
    expect(sanitizeProject({ id: 'p1', name: 'Antigo', settings: { masterVolume: 0.8 } })?.settings.levelMusic).toBe(false)
    expect(sanitizeProject({ id: 'p2', name: 'Sem ajustes' })?.settings.levelMusic).toBe(false)
    expect(sanitizeSettings(undefined).levelMusic).toBe(false)
    expect(sanitizeSettings({ levelMusic: 'sim' }).levelMusic).toBe(false)
    expect(sanitizeSettings({ levelMusic: 1 }).levelMusic).toBe(false)
    expect(sanitizeSettings({ levelMusic: null }).levelMusic).toBe(false)
    expect(sanitizeSettings({ levelMusic: false }).levelMusic).toBe(false)
  })

  it('ligar e desligar no app continua valendo', () => {
    const settings = createProject('x').settings
    expect(normalizeSettings({ ...settings, levelMusic: false }).levelMusic).toBe(false)
    expect(normalizeSettings({ ...settings, levelMusic: true }).levelMusic).toBe(true)
  })

  it('volume medido vindo de fora: forma e faixas conferidas; o resto vira "não medido"', () => {
    expect(sanitizeLoudness({ status: 'measured', lufs: -9.8, peak: -0.3 })).toEqual({ status: 'measured', lufs: -9.8, peak: -0.3 })
    expect(sanitizeLoudness({ status: 'tooLong', extra: 1 })).toEqual({ status: 'tooLong' })
    expect(sanitizeLoudness({ status: 'silent' })).toEqual({ status: 'silent' })
    expect(sanitizeLoudness(undefined)).toBeNull() // registro antigo, sem o campo
    expect(sanitizeLoudness({ status: 'measured', lufs: 'alto', peak: -1 })).toBeNull()
    expect(sanitizeLoudness({ status: 'measured', lufs: -80, peak: -1 })).toBeNull() // abaixo do gate: impossível
    expect(sanitizeLoudness({ status: 'measured', lufs: -10, peak: Number.NaN })).toBeNull()
    expect(sanitizeLoudness({ status: 'measured', lufs: -10 })).toBeNull()
    expect(sanitizeLoudness({ status: 'medindo' })).toBeNull()
    expect(sanitizeLoudness([1, 2])).toBeNull()
  })
})

describe('Abaixar sem parar (campos novos)', () => {
  it('evento novo: o botão Abaixar deixa no fundo baixo, a 20%; relido do banco ou de uma cópia, continua assim', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ lowerMode: 'fundo', lowerLevel: 0.2 })
    expect(createProject('x').settings).toMatchObject({ lowerMode: 'fundo', lowerLevel: 0.2 })
    const project = createProject('Formatura')
    project.settings = { ...project.settings, lowerMode: 'pausa', lowerLevel: 0.35 }
    expect(sanitizeProject(structuredClone(project))).toEqual(project)
  })

  it('evento de versão anterior (sem os campos) abre no fundo baixo, a 20%', () => {
    expect(sanitizeProject({ id: 'p1', name: 'Antigo', settings: { masterVolume: 0.8 } })?.settings).toMatchObject({
      lowerMode: 'fundo',
      lowerLevel: 0.2,
    })
    expect(sanitizeProject({ id: 'p2', name: 'Sem ajustes' })?.settings).toMatchObject({ lowerMode: 'fundo', lowerLevel: 0.2 })
    expect(sanitizeSettings(undefined)).toMatchObject({ lowerMode: 'fundo', lowerLevel: 0.2 })
  })

  it('os três jeitos voltam como foram guardados; um jeito estranho vira o fundo', () => {
    for (const lowerMode of ['fundo', 'mudo', 'pausa']) expect(sanitizeSettings({ lowerMode }).lowerMode).toBe(lowerMode)
    expect(sanitizeSettings({ lowerMode: 'sumir' }).lowerMode).toBe('fundo')
    expect(sanitizeSettings({ lowerMode: 2 }).lowerMode).toBe('fundo')
    const settings = createProject('x').settings
    expect(normalizeSettings({ ...settings, lowerMode: 'parar' as never }).lowerMode).toBe('fundo')
    expect(normalizeSettings({ ...settings, lowerMode: 'mudo' }).lowerMode).toBe('mudo')
  })

  it('volume do fundo preso a 5–50%; valor estranho vira 20%', () => {
    expect(sanitizeSettings({ lowerLevel: 0.35 }).lowerLevel).toBe(0.35)
    expect(sanitizeSettings({ lowerLevel: 0.01 }).lowerLevel).toBe(0.05)
    expect(sanitizeSettings({ lowerLevel: 0.9 }).lowerLevel).toBe(0.5)
    expect(sanitizeSettings({ lowerLevel: 'alto' }).lowerLevel).toBe(0.2)
    expect(sanitizeSettings({ lowerLevel: Number.NaN }).lowerLevel).toBe(0.2)
    const settings = createProject('x').settings
    expect(normalizeSettings({ ...settings, lowerLevel: 2 }).lowerLevel).toBe(0.5)
    expect(normalizeSettings({ ...settings, lowerLevel: 0 }).lowerLevel).toBe(0.05)
  })
})

describe('equalizador (campos novos)', () => {
  const FLAT: EqBands = { low: 0, mid: 0, high: 0 }

  it('faixa nova e evento novo nascem zerados; valores válidos passam intactos pelo banco e pela cópia', () => {
    expect(createCue().eq).toEqual(FLAT)
    expect(createProject('x').settings.masterEq).toEqual(FLAT)
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Hino', eq: { low: 3, mid: -4.5, high: 12 } }))
    project.settings.masterEq = { low: -12, mid: 0.5, high: 0 }
    expect(sanitizeProject(structuredClone(project))).toEqual(project)
  })

  it('evento de versão anterior (sem os campos): faixas e Geral em 0 dB, o som como estava', () => {
    const antigo = sanitizeProject({
      id: 'p1',
      name: 'Antigo',
      cues: [{ id: 'c1', name: 'Entrada' }],
      settings: { masterVolume: 0.8 },
    })
    expect(antigo?.cues[0].eq).toEqual(FLAT)
    expect(antigo?.settings.masterEq).toEqual(FLAT)
    expect(sanitizeSettings(undefined).masterEq).toEqual(FLAT)
  })

  it('inválido vira 0 dB (nunca um extremo); fora de ±12 dB vai ao limite; fora do passo, ao 0,5 dB mais perto', () => {
    expect(sanitizeEq({ low: 'alto', mid: null, high: Number.NaN })).toEqual(FLAT)
    expect(sanitizeEq({ low: Number.POSITIVE_INFINITY, mid: true, high: [3] })).toEqual(FLAT)
    expect(sanitizeEq({ low: 40, mid: -99, high: 3.3 })).toEqual({ low: 12, mid: -12, high: 3.5 })
    expect(sanitizeEq([1, 2, 3])).toEqual(FLAT)
    expect(sanitizeEq('zerado')).toEqual(FLAT)
    expect(sanitizeEq({ low: 1, mid: 2, high: 3, extra: 9 })).toEqual({ low: 1, mid: 2, high: 3 })
    expect(Object.is(sanitizeEq({ low: -0.1, mid: 0, high: 0 }).low, 0)).toBe(true) // nada de "−0 dB"
    expect(sanitizeCue({ id: 'c1', name: 'Hino', eq: { low: 20, mid: 'x' } })?.eq).toEqual({ low: 12, mid: 0, high: 0 })
    expect(sanitizeSettings({ masterEq: { high: -30 } }).masterEq).toEqual({ low: 0, mid: 0, high: -12 })
  })

  it('normalização (o que o app grava): limites e passo; já certo, volta o mesmo objeto', () => {
    expect(normalizeCue(createCue({ eq: { low: 13, mid: -0.26, high: 0 } })).eq).toEqual({ low: 12, mid: -0.5, high: 0 })
    const settings = createProject('x').settings
    expect(normalizeSettings({ ...settings, masterEq: { low: 0, mid: 0, high: -13 } }).masterEq).toEqual({
      low: 0,
      mid: 0,
      high: -12,
    })
    const eq = { low: 3, mid: -1.5, high: 0 }
    expect(normalizeEq(eq)).toBe(eq)
    expect(normalizeEq(undefined as unknown as EqBands)).toEqual(FLAT)
  })

  it('zerado e iguais', () => {
    expect(isFlatEq(FLAT)).toBe(true)
    expect(isFlatEq({ low: 0, mid: 0.5, high: 0 })).toBe(false)
    expect(sameEq({ low: 1, mid: 2, high: 3 }, { low: 1, mid: 2, high: 3 })).toBe(true)
    expect(sameEq({ low: 1, mid: 2, high: 3 }, { low: 1, mid: 2, high: 0 })).toBe(false)
  })
})

describe('título e autores da música (campos novos)', () => {
  it('padrões: faixa e efeito sem título nem autores; efeito fora do relatório do ECAD', () => {
    expect(createCue()).toMatchObject({ songTitle: '', songAuthors: '' })
    expect(createPad('A', 0)).toMatchObject({ songTitle: '', songAuthors: '', ecad: false })
  })

  it('evento de versão anterior (sem os campos) abre com os padrões', () => {
    expect(sanitizeCue({ id: 'c1', name: 'Antiga' })).toMatchObject({ songTitle: '', songAuthors: '' })
    expect(sanitizePad({ id: 'p1', slot: 0, name: 'Antigo' })).toMatchObject({ songTitle: '', songAuthors: '', ecad: false })
  })

  it('valores guardados voltam como foram; tipo estranho vira o padrão', () => {
    expect(sanitizeCue({ id: 'c1', songTitle: 'Hino', songAuthors: 'A / B' })).toMatchObject({ songTitle: 'Hino', songAuthors: 'A / B' })
    expect(sanitizePad({ id: 'p1', slot: 1, songTitle: 'Palma', songAuthors: 'X', ecad: true })).toMatchObject({
      songTitle: 'Palma',
      songAuthors: 'X',
      ecad: true,
    })
    expect(sanitizeCue({ id: 'c2', songTitle: 5, songAuthors: null })).toMatchObject({ songTitle: '', songAuthors: '' })
    expect(sanitizePad({ id: 'p2', slot: 1, ecad: 'sim' })?.ecad).toBe(false)
  })

  it('limite de 200 caracteres em cada campo, ao ler e ao normalizar', () => {
    const long = 'x'.repeat(250)
    const cue = sanitizeCue({ id: 'c3', songTitle: long, songAuthors: long })
    expect(cue?.songTitle).toHaveLength(200)
    expect(cue?.songAuthors).toHaveLength(200)
    const pad = sanitizePad({ id: 'p3', slot: 2, songTitle: long, songAuthors: long })
    expect(pad?.songTitle).toHaveLength(200)
    expect(pad?.songAuthors).toHaveLength(200)
    expect(normalizeCue({ ...createCue(), songTitle: long }).songTitle).toHaveLength(200)
    expect(normalizePad({ ...createPad('A', 0), songAuthors: long }).songAuthors).toHaveLength(200)
  })
})

describe('passos no roteiro', () => {
  const rawOld = { id: 'c1', name: 'Antiga', autoFollow: false }

  it('faixa de evento antigo continua igual: sem a chave step', () => {
    expect('step' in sanitizeCue(rawOld)!).toBe(false)
  })

  it('passo tem os mesmos limites de texto da música', () => {
    const long = 'x'.repeat(2100)
    const cue = normalizeCue(createCue({ step: { kind: 'group', count: 2 }, note: long, songTitle: long, songAuthors: long }))
    expect([cue.note.length, cue.songTitle.length, cue.songAuthors.length]).toEqual([2000, 200, 200])
  })

  it('passo é lido e a linha fica sem áudio', () => {
    const cue = sanitizeCue({ ...rawOld, assetId: 'x', autoFollow: true, step: { kind: 'wait', seconds: 7 } })!
    expect(cue.step).toEqual({ kind: 'wait', seconds: 7, from: 'end' })
    expect([cue.assetId, cue.autoFollow, cue.loop, cue.vamp]).toEqual([null, false, false, false])
  })
})
