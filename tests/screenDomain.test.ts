import { describe, expect, it } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import {
  SLIDE_SECONDS,
  isVideoCue,
  normalizeVideoCue,
  remapScreenAssets,
  sanitizeCueScreen,
  sanitizeVideoRef,
  screenAssetIds,
  videoFilesOf,
} from '../src/domain/screen'
import { STEP_NAMES, createStepCue, sanitizeStep } from '../src/domain/steps'
import { sanitizeCue, sanitizeProject } from '../src/domain/validation'

// Telão: tipos novos (linha Foto, Sequência de fotos, vídeo com som, imagem presa à música, tela fixa).
// Dados sintéticos: ids e nomes inventados.

describe('passos Foto e Sequência de fotos', () => {
  it('sanitizeStep keeps photo and slideshow', () => {
    expect(sanitizeStep({ kind: 'photo', assetId: 'f1' })).toEqual({ kind: 'photo', assetId: 'f1' })
    expect(sanitizeStep({ kind: 'photo' })).toEqual({ kind: 'photo', assetId: null })
    expect(sanitizeStep({ kind: 'slideshow', assetIds: ['f1', 'f2', 'f1', 3, ''], seconds: 8 })).toEqual({
      kind: 'slideshow',
      assetIds: ['f1', 'f2'],
      seconds: 8,
    })
    expect(STEP_NAMES.photo).toBe('Foto')
    expect(STEP_NAMES.slideshow).toBe('Sequência de fotos')
    expect(createStepCue('photo')).toEqual({ name: 'Foto', step: { kind: 'photo', assetId: null } })
    expect(createStepCue('slideshow')).toEqual({
      name: 'Sequência de fotos',
      step: { kind: 'slideshow', assetIds: [], seconds: 5 },
    })
  })

  it('slideshow seconds clamp to 2..60 and default 5', () => {
    expect(SLIDE_SECONDS).toEqual({ min: 2, max: 60, default: 5 })
    const seconds = (raw: unknown): unknown => (sanitizeStep({ kind: 'slideshow', assetIds: [], seconds: raw }) as { seconds: number }).seconds
    expect(seconds(1)).toBe(2)
    expect(seconds(600)).toBe(60)
    expect(seconds(undefined)).toBe(5)
    expect(seconds('x')).toBe(5)
    expect(seconds(Number.NaN)).toBe(5)
    const many = Array.from({ length: 400 }, (_, i) => `f${i}`)
    expect((sanitizeStep({ kind: 'slideshow', assetIds: many }) as { assetIds: string[] }).assetIds).toHaveLength(300)
  })

  it('linha de passo Foto não leva vídeo nem imagem presa', () => {
    const cue = sanitizeCue({ id: 'p', name: 'Foto', step: { kind: 'photo', assetId: 'f1' }, video: { file: 'a.mp4', duration: 3 } })
    expect(cue?.video).toBeUndefined()
    expect(cue?.screen).toBeUndefined()
  })
})

describe('vídeo com som e imagem presa à música', () => {
  it('video cue drops loop vamp smartFollow and screen', () => {
    const raw = {
      id: 'v',
      name: 'Abertura',
      video: { file: 'abc_1-2.mp4', duration: 12.5 },
      screen: { kind: 'photo', assetId: 'f1' },
      loop: true,
      vamp: true,
      vampStart: 1,
      vampEnd: 5,
      autoFollow: true,
      smartFollow: true,
    }
    const cue = sanitizeCue(raw)
    expect(cue).not.toBeNull()
    expect(cue?.video).toEqual({ file: 'abc_1-2.mp4', duration: 12.5 })
    expect(cue).toMatchObject({ loop: false, vamp: false, smartFollow: false, autoFollow: true, assetId: null })
    expect(cue && 'screen' in cue).toBe(false)
    expect(isVideoCue(cue!)).toBe(true)

    const music = createCue({ loop: true, screen: { kind: 'photo', assetId: 'f1' } })
    expect(isVideoCue(music)).toBe(false)
    expect(normalizeVideoCue(music)).toBe(music)
  })

  it('bad video file name is dropped', () => {
    for (const file of ['../x.mp4', 'a b.mp4', 'x.exe', 'x.MP4', `${'a'.repeat(65)}.mp4`, 'a/b.mp4', '', 3]) {
      expect(sanitizeVideoRef({ file, duration: 1 })).toBeUndefined()
    }
    expect(sanitizeVideoRef('a.mp4')).toBeUndefined()
    expect(sanitizeVideoRef({ file: 'a.webm', duration: -1 })).toEqual({ file: 'a.webm', duration: 0 })
    expect(sanitizeVideoRef({ file: 'a.mov' })).toEqual({ file: 'a.mov', duration: 0 })
    const cue = sanitizeCue({ id: 'v', name: 'Ruim', video: { file: '..\\x.mp4', duration: 1 }, loop: true })
    expect(cue?.video).toBeUndefined()
    expect(cue?.loop).toBe(true)
    expect(sanitizeCueScreen({ kind: 'video', video: { file: 'bad name.mp4', duration: 1 } })).toBeUndefined()
    expect(sanitizeCueScreen({ kind: 'video', video: { file: 'loop.webm', duration: 4 } })).toEqual({
      kind: 'video',
      video: { file: 'loop.webm', duration: 4 },
    })
    expect(sanitizeCueScreen({ kind: 'photo', assetId: '' })).toBeUndefined()
    expect(sanitizeCueScreen({ kind: 'other' })).toBeUndefined()
  })

  it('screenAssetIds lists every photo id once', () => {
    const project = createProject('Formatura')
    project.settings.screenImageId = 'logo'
    project.cues.push(
      createCue({ name: 'Foto 1', step: { kind: 'photo', assetId: 'f1' } }),
      createCue({ name: 'Foto vazia', step: { kind: 'photo', assetId: null } }),
      createCue({ name: 'Seq', step: { kind: 'slideshow', assetIds: ['f1', 'f2', 'logo'], seconds: 5 } }),
      createCue({ name: 'Música', assetId: 'a1', screen: { kind: 'photo', assetId: 'f3' } }),
      createCue({ name: 'Com loop', assetId: 'a2', screen: { kind: 'video', video: { file: 'l.webm', duration: 2 } } }),
      createCue({ name: 'Vídeo', video: { file: 'v.mp4', duration: 9 } }),
    )
    expect(screenAssetIds(project).sort()).toEqual(['f1', 'f2', 'f3', 'logo'])
    expect(videoFilesOf(project).sort()).toEqual(['l.webm', 'v.mp4'])
  })

  it('remapScreenAssets troca os ids das fotos', () => {
    const map = (id: string): string => `n-${id}`
    const seq = createCue({ step: { kind: 'slideshow', assetIds: ['a', 'b'], seconds: 3 } })
    expect(remapScreenAssets(seq, map).step).toEqual({ kind: 'slideshow', assetIds: ['n-a', 'n-b'], seconds: 3 })
    const photo = createCue({ step: { kind: 'photo', assetId: 'a' } })
    expect(remapScreenAssets(photo, map).step).toEqual({ kind: 'photo', assetId: 'n-a' })
    const music = createCue({ screen: { kind: 'photo', assetId: 'a' } })
    expect(remapScreenAssets(music, map).screen).toEqual({ kind: 'photo', assetId: 'n-a' })
    const plain = createCue()
    expect(remapScreenAssets(plain, map)).toBe(plain)
  })

  it('old event without screen fields loads unchanged', () => {
    // Evento como a versão de hoje grava (cópia 7): sem `video`, `screen`, passos de foto nem `screenImageId`.
    const project = createProject('Formatura')
    project.cues.push(createCue({ name: 'Entrada', assetId: 'a1', loop: true }), createCue({ name: 'Hino', assetId: 'a2', smartFollow: true, autoFollow: true }))
    project.cues.push(createCue({ ...createStepCue('wait') }))
    const raw = JSON.parse(JSON.stringify(project)) as Record<string, unknown>
    delete (raw.settings as Record<string, unknown>).screenImageId
    const loaded = sanitizeProject(raw)
    expect(loaded).not.toBeNull()
    expect(loaded?.settings.screenImageId).toBeNull()
    for (const cue of loaded!.cues) {
      expect('video' in cue).toBe(false)
      expect('screen' in cue).toBe(false)
    }
    // O resto é o mesmo de antes: carregar de novo o que saiu não muda nada.
    expect(sanitizeProject(JSON.parse(JSON.stringify(loaded)))).toEqual(loaded)
    expect(loaded?.cues.map((c) => [c.name, c.loop, c.smartFollow])).toEqual([
      ['Entrada', true, false],
      ['Hino', false, true],
      ['Esperar', false, false],
    ])
    expect(loaded).toEqual({ ...project, settings: { ...project.settings, screenImageId: null } })
  })

  it('tela fixa estranha vira preta', () => {
    const project = createProject('X')
    expect(project.settings.screenImageId).toBeNull()
    const raw = JSON.parse(JSON.stringify(project)) as { settings: Record<string, unknown> }
    raw.settings.screenImageId = 42
    expect(sanitizeProject(raw)?.settings.screenImageId).toBeNull()
    raw.settings.screenImageId = 'logo'
    expect(sanitizeProject(raw)?.settings.screenImageId).toBe('logo')
  })
})
