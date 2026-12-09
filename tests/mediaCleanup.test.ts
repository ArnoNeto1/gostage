import { describe, expect, it, vi } from 'vitest'
import { createCue, createProject } from '../src/domain/defaults'
import type { Cue, Project } from '../src/domain/types'
import { filesInUse, restoreThenCleanMedia, runMediaCleanup } from '../src/projector/mediaCleanup'

const withCues = (cues: Cue[]): Project => ({ ...createProject('Evento'), cues })

describe('limpeza da pasta midia', () => {
  it('filesInUse reúne os vídeos de todos os eventos, das linhas de vídeo e dos loops presos às músicas', () => {
    const a = withCues([
      createCue({ name: 'Clipe', video: { file: 'v1.mp4', duration: 10 } }),
      createCue({ name: 'Música', assetId: 'x', screen: { kind: 'video', video: { file: 'loop1.webm', duration: 5 } } }),
      createCue({ name: 'Sem nada' }),
    ])
    const b = withCues([createCue({ video: { file: 'v1.mp4', duration: 10 } }), createCue({ video: { file: 'v2.mov', duration: 3 } })])
    expect([...filesInUse([a, b])].sort()).toEqual(['loop1.webm', 'v1.mp4', 'v2.mov'])
    expect(filesInUse([]).size).toBe(0)
  })

  it('manda ao app tudo o que algum evento usa (a carência de 2 min é do app)', async () => {
    const cleanup = vi.fn()
    const p = withCues([createCue({ video: { file: 'apagada.mp4', duration: 1 } })])
    await runMediaCleanup({ allProjects: () => Promise.resolve([p]), cleanup })
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect([...(cleanup.mock.calls[0][0] as Iterable<string>)]).toEqual(['apagada.mp4'])
  })

  it('se não conseguiu ler os eventos, não limpa nada', async () => {
    const cleanup = vi.fn()
    await runMediaCleanup({ allProjects: () => Promise.reject(new Error('banco')), cleanup })
    expect(cleanup).not.toHaveBeenCalled()
  })
})

describe('limpeza depois de abrir o app', () => {
  it('uma falha da limpeza nunca vira "Não foi possível abrir o banco local"', async () => {
    const fail = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await restoreThenCleanMedia(
      () => Promise.resolve(),
      () => Promise.reject(new Error('post caiu')),
      fail,
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(fail).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('nem se a limpeza estourar na hora', async () => {
    const fail = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await restoreThenCleanMedia(
      () => Promise.resolve(),
      () => {
        throw new Error('cleanup')
      },
      fail,
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(fail).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('falha ao abrir: avisa e não limpa', async () => {
    const fail = vi.fn()
    const clean = vi.fn(() => Promise.resolve())
    await restoreThenCleanMedia(() => Promise.reject(new Error('banco')), clean, fail)
    expect(fail).toHaveBeenCalledWith('banco')
    expect(clean).not.toHaveBeenCalled()
  })
})
