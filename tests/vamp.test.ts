import { beforeEach, describe, expect, it } from 'vitest'
import { buildChecklist, type ChecklistInput } from '../src/app/checklist'
import { cueExits } from '../src/app/printSheet'
import { buildPreviewCue } from '../src/audio/decisions'
import { DEFAULT_SETTINGS, createCue, createProject } from '../src/domain/defaults'
import { effectiveFollow } from '../src/domain/sequence'
import { normalizeCue, sanitizeCue } from '../src/domain/validation'
import { useProjectStore } from '../src/store/projectStore'

// Repetir trecho (vamp): os campos da faixa e o que depende deles fora do motor.

describe('padrão e leitura', () => {
  it('faixa nova abre sem trecho', () => {
    expect(createCue()).toMatchObject({ vamp: false, vampStart: 0, vampEnd: 0 })
  })

  it('evento antigo (sem os campos) abre com vamp desligado', () => {
    const cue = sanitizeCue({ id: 'a', name: 'Entrada', loop: false })
    expect(cue).toMatchObject({ vamp: false, vampStart: 0, vampEnd: 0 })
  })

  it('lê os campos novos e descarta lixo', () => {
    expect(sanitizeCue({ id: 'a', name: 'x', vamp: true, vampStart: 10, vampEnd: 20 })).toMatchObject({
      vamp: true,
      vampStart: 10,
      vampEnd: 20,
    })
    expect(sanitizeCue({ id: 'a', name: 'x', vamp: 'sim', vampStart: 'a', vampEnd: null })).toMatchObject({
      vamp: false,
      vampStart: 0,
      vampEnd: 0,
    })
  })
})

describe('normalizeCue com trecho', () => {
  const on = (partial = {}) => createCue({ vamp: true, vampStart: 10, vampEnd: 20, ...partial })

  it('trecho dentro da região fica como está', () => {
    expect(normalizeCue(on({ trimIn: 5, trimOut: 60 }))).toMatchObject({ vamp: true, vampStart: 10, vampEnd: 20 })
  })

  it('marcadores presos à região [trimIn, trimOut]', () => {
    expect(normalizeCue(on({ trimIn: 12, trimOut: 18 }))).toMatchObject({ vamp: true, vampStart: 12, vampEnd: 18 })
    expect(normalizeCue(on({ trimIn: 0, trimOut: 15 }))).toMatchObject({ vampStart: 10, vampEnd: 15 })
  })

  it('sem trimOut usa a duração, quando conhecida', () => {
    expect(normalizeCue(on({ vampEnd: 90 }), { duration: 40 })).toMatchObject({ vamp: true, vampEnd: 40 })
    expect(normalizeCue(on({ vampEnd: 90 }))).toMatchObject({ vamp: true, vampEnd: 90 })
  })

  it('trecho menor que 1 s desliga o vamp', () => {
    expect(normalizeCue(on({ vampStart: 10, vampEnd: 10.5 })).vamp).toBe(false)
    expect(normalizeCue(on({ vampStart: 20, vampEnd: 10 })).vamp).toBe(false)
    expect(normalizeCue(on({ trimIn: 10, trimOut: 10.5 })).vamp).toBe(false)
    expect(normalizeCue(on({ vampStart: 10, vampEnd: 11 })).vamp).toBe(true)
  })

  it('vamp e loop não convivem: sem patch vale o vamp', () => {
    expect(normalizeCue(on({ loop: true }))).toMatchObject({ vamp: true, loop: false })
  })

  it('com patch, quem chegou por último vence', () => {
    const withVamp = on()
    expect(normalizeCue({ ...withVamp, loop: true }, { patch: { loop: true } })).toMatchObject({ vamp: false, loop: true })
    const withLoop = createCue({ loop: true, vampStart: 10, vampEnd: 20 })
    expect(normalizeCue({ ...withLoop, vamp: true }, { patch: { vamp: true } })).toMatchObject({ vamp: true, loop: false })
    expect(normalizeCue({ ...withLoop, vamp: true }, { patch: { vampStart: 10 } })).toMatchObject({ vamp: true, loop: false })
  })
})

describe('loja', () => {
  const state = () => useProjectStore.getState()
  const cue = () => state().project?.cues[0]
  beforeEach(() => {
    state().setLoadedProject(createProject('Evento'), [])
    state().clearHistory()
  })

  it('ligar o repetir desliga o trecho e vice-versa', () => {
    const added = state().addCue({ name: 'Hino', assetId: 'h1' })
    if (!added) throw new Error('faixa não criada')
    state().updateCue(added.id, { vamp: true, vampStart: 10, vampEnd: 20 })
    expect(cue()).toMatchObject({ vamp: true, loop: false })
    state().updateCue(added.id, { loop: true })
    expect(cue()).toMatchObject({ vamp: false, loop: true })
    state().updateCue(added.id, { vamp: true })
    expect(cue()).toMatchObject({ vamp: true, loop: false })
  })

  it('trocar o áudio desliga o trecho (junto com o corte)', () => {
    const added = state().addCue({ name: 'Hino', assetId: 'h1', vamp: true, vampStart: 10, vampEnd: 20 })
    if (!added) throw new Error('faixa não criada')
    expect(cue()?.vamp).toBe(true)
    state().updateCue(added.id, { assetId: 'h2' })
    expect(cue()).toMatchObject({ assetId: 'h2', vamp: false, trimIn: 0, trimOut: null })
    state().undo()
    expect(cue()).toMatchObject({ assetId: 'h1', vamp: true, vampStart: 10, vampEnd: 20 })
  })

  it('trocar o áudio zera os marcadores do trecho: eram do arquivo anterior e nunca voltam com outro (Desfazer devolve)', () => {
    const added = state().addCue({ name: 'Hino', assetId: 'h1', vamp: true, vampStart: 10, vampEnd: 20 })
    if (!added) throw new Error('faixa não criada')
    state().updateCue(added.id, { assetId: 'h2' })
    expect(cue()).toMatchObject({ assetId: 'h2', vamp: false, vampStart: 0, vampEnd: 0 })
    state().undo()
    expect(cue()).toMatchObject({ assetId: 'h1', vamp: true, vampStart: 10, vampEnd: 20 })
  })

  it('usa a duração do arquivo para prender o fim do trecho', () => {
    state().upsertAsset({
      id: 'h1',
      projectId: 'p',
      name: 'h.mp3',
      mimeType: 'audio/mpeg',
      size: 1,
      duration: 30,
      createdAt: 1,
      loudness: null,
    } as never)
    const added = state().addCue({ name: 'Hino', assetId: 'h1' })
    if (!added) throw new Error('faixa não criada')
    state().updateCue(added.id, { vamp: true, vampStart: 10, vampEnd: 90 })
    expect(cue()).toMatchObject({ vamp: true, vampEnd: 30 })
  })
})

describe('prévia comum', () => {
  it('toca a região reta, sem o trecho', () => {
    const cue = createCue({ trimIn: 0, trimOut: 60, vamp: true, vampStart: 10, vampEnd: 20 })
    expect(buildPreviewCue(cue, 'start', 6, 100)).toMatchObject({ vamp: false })
  })
})

describe('emenda', () => {
  it('faixa com trecho pode emendar (ao contrário do repetir)', () => {
    const settings = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceFollowSeconds: 5 }
    const vamp = createCue({ vamp: true, vampStart: 10, vampEnd: 20 })
    expect(effectiveFollow(vamp, settings)).toMatchObject({ autoFollow: true, autoFollowSeconds: 5 })
    expect(effectiveFollow(createCue({ loop: true }), settings).autoFollow).toBe(false)
  })
})

describe('roteiro impresso e checagem', () => {
  it('a saída da faixa com trecho', () => {
    const vamp = createCue({ vamp: true, vampStart: 10, vampEnd: 20, autoFollow: true })
    expect(cueExits(vamp, 120, DEFAULT_SETTINGS)).toBe('Repete o trecho até o TOCAR · depois emenda na próxima (6 s)')
  })

  it('a faixa com trecho segue o roteiro em sequência e a saída gradual depois da repetição', () => {
    const vamp = createCue({ vamp: true, vampStart: 10, vampEnd: 20 })
    const sequence = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceFollowSeconds: 4 }
    expect(cueExits(vamp, 120, sequence)).toBe('Repete o trecho até o TOCAR · depois emenda na próxima (4 s)')
    const fading = createCue({ vamp: true, vampStart: 10, vampEnd: 20, trimOut: 100, fadeOut: 2 })
    expect(cueExits(fading, 120, DEFAULT_SETTINGS)).toBe('Repete o trecho até o TOCAR · depois saída gradual (2 s)')
  })

  it('a faixa com trecho sem emenda nem saída gradual fica só com a repetição', () => {
    const vamp = createCue({ vamp: true, vampStart: 10, vampEnd: 20, fadeOut: 0 })
    expect(cueExits(vamp, 120, DEFAULT_SETTINGS)).toBe('Repete o trecho até o TOCAR')
  })

  it('um item informativo por faixa com trecho', () => {
    const base = { hasAudio: true, seconds: 60, measured: true, smartFollow: false, smartPending: false }
    const input = {
      now: 0,
      audio: { ready: true, contextState: 'running' },
      output: { supported: true, deviceId: 'mesa', missing: false, label: 'Mesa' },
      preview: { deviceId: 'fone', missing: false, sharesEventOutput: false, label: 'Fone' },
      cues: [
        { ...base, id: 'c1', name: 'Entrada' },
        { ...base, id: 'c2', name: 'Hino', vamp: true },
        { ...base, id: 'c3', name: 'Valsa', vamp: true },
      ],
      pads: [],
      levelMusic: true,
      storage: { desktop: true, persisted: true, freeBytes: null },
      backup: { last: null, updatedAt: 0, access: 'none', copying: false },
      battery: null,
      wake: 'active',
      masterVolume: 1,
      steps: [],
    } as unknown as ChecklistInput
    const items = buildChecklist(input).filter((item) => item.id.startsWith('vamp'))
    expect(items.map((item) => item.id)).toEqual(['vamp-c2', 'vamp-c3'])
    expect(items[0]).toMatchObject({ tone: 'info', text: '«Hino» repete um trecho: o TOCAR seguinte sai da repetição.' })
    expect(items[1].text).toBe('«Valsa» repete um trecho: o TOCAR seguinte sai da repetição.')
  })
})
