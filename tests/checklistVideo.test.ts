import { describe, expect, it } from 'vitest'
import { buildChecklist, type ChecklistInput } from '../src/app/checklist'
import { findMissingScreenMedia } from '../src/app/screenChecks'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue, Project } from '../src/domain/types'

const withCues = (cues: Cue[]): Project => ({ ...createProject('Evento'), cues })
const GB = 1024 ** 3
const base: ChecklistInput = {
  now: 0,
  audio: { ready: true, contextState: 'running' },
  output: { supported: true, deviceId: 'mesa', missing: false, label: 'Mesa' },
  preview: { deviceId: 'fone', missing: false, sharesEventOutput: false, label: 'Fone' },
  cues: [],
  pads: [],
  levelMusic: true,
  storage: { desktop: true, persisted: true, freeBytes: 50 * GB },
  backup: { last: null, updatedAt: 0, access: 'granted', copying: false },
  battery: null,
  wake: 'active',
  masterVolume: 1,
  panicKey: 'Esc',
  steps: [],
}
const have = (files: string[], photos: string[] = []) => ({ hasVideo: (f: string) => files.includes(f), hasPhoto: (id: string) => photos.includes(id) })

describe('mídia do telão que falta', () => {
  it('linha de vídeo presente não vira "sem áudio" nem espera medição; a que falta vai só no item do telão', () => {
    const cue = { id: 'v', name: 'Clipe', seconds: 4, measured: false, smartFollow: false, smartPending: false, video: true }
    const ok = buildChecklist({ ...base, cues: [{ ...cue, hasAudio: true }] })
    expect(ok.find((i) => i.id === 'script')?.tone).toBe('ok')
    expect(ok.find((i) => i.id === 'leveling')?.tone).toBe('ok')
    const gone = buildChecklist({ ...base, cues: [{ ...cue, hasAudio: false }] })
    expect(gone.find((i) => i.id === 'script')?.tone).toBe('ok')
  })

  it('missing video is flagged: linha de vídeo e loop de música cujo arquivo não está aqui', () => {
    const p = withCues([
      createCue({ id: 'a', name: 'Clipe', video: { file: 'falta.mp4', duration: 4 } }),
      createCue({ id: 'b', name: 'Presente', video: { file: 'ok.mp4', duration: 4 } }),
      createCue({ id: 'c', name: 'Valsa', assetId: 'x', screen: { kind: 'video', video: { file: 'loop.webm', duration: 4 } } }),
    ])
    const m = findMissingScreenMedia(p, have(['ok.mp4']))
    expect(m.videos).toEqual([{ id: 'a', name: 'Clipe' }, { id: 'c', name: 'Valsa' }])
    expect(m.photos).toEqual([])
  })

  it('foto, sequência e foto presa sem a imagem (backup restaurado sem elas)', () => {
    const p = withCues([
      createCue({ id: 'f', name: 'Foto 1', step: { kind: 'photo', assetId: 'p1' } }),
      createCue({ id: 's', name: 'Fotos', step: { kind: 'slideshow', assetIds: ['p2', 'p3'], seconds: 5 } }),
      createCue({ id: 'm', name: 'Música', assetId: 'x', screen: { kind: 'photo', assetId: 'p4' } }),
      createCue({ id: 'g', name: 'Boa', step: { kind: 'photo', assetId: 'p5' } }),
    ])
    expect(findMissingScreenMedia(p, have([], ['p2', 'p3', 'p5'])).photos.map((r) => r.id)).toEqual(['f', 'm'])
    expect(findMissingScreenMedia(p, have([], ['p1', 'p2', 'p4', 'p5'])).photos.map((r) => r.id)).toEqual(['s'])
  })

  it('o item da checagem aparece só com falta, em atenção, com as linhas citadas', () => {
    expect(buildChecklist({ ...base, screen: { videos: [], photos: [] } }).some((i) => i.id === 'screenMedia')).toBe(false)
    const items = buildChecklist({ ...base, screen: { videos: [{ id: 'a', name: 'Clipe' }, { id: 'c', name: 'Valsa' }], photos: [] } })
    const v = items.find((i) => i.id === 'screenMedia')
    expect(v?.tone).toBe('warn')
    expect(v?.text).toContain('2 vídeos não estão neste computador')
    expect(v?.text).toContain('"Clipe"')
    const one = buildChecklist({ ...base, screen: { videos: [{ id: 'a', name: 'Clipe' }], photos: [{ id: 'b', name: 'Foto 1' }] } })
    expect(one.find((i) => i.id === 'screenMedia')?.text).toContain('1 vídeo não está neste computador')
    expect(one.find((i) => i.id === 'screenMediaPhoto')?.text).toContain('1 foto não está neste evento')
  })
})
