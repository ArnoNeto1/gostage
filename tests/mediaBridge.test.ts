import { describe, expect, it, vi } from 'vitest'
import {
  MEDIA_ORIGIN,
  importVideoFile,
  listMediaFiles,
  mediaUrl,
  requestMediaCleanup,
  type MediaBridgeDeps,
} from '../src/projector/mediaBridge'

interface Harness {
  deps: MediaBridgeDeps
  posts: Record<string, unknown>[]
  withFile: { message: Record<string, unknown>; file: File }[]
  send(data: unknown): void
  listeners(): number
}

function setup(): Harness {
  const posts: Record<string, unknown>[] = []
  const withFile: { message: Record<string, unknown>; file: File }[] = []
  const handlers = new Set<(d: unknown) => void>()
  const deps: MediaBridgeDeps = {
    post: (m) => posts.push(m as Record<string, unknown>),
    postWithFile: (m, file) => withFile.push({ message: m as Record<string, unknown>, file }),
    listen: (h) => {
      handlers.add(h)
      return () => handlers.delete(h)
    },
  }
  return { deps, posts, withFile, send: (d) => [...handlers].forEach((h) => h(d)), listeners: () => handlers.size }
}

const video = (name = 'Formatura.MP4') => new File([new Uint8Array([1, 2, 3])], name, { type: 'video/mp4' })

describe('ponte dos vídeos do telão', () => {
  it('importVideoFile resolves on import-done for its id', async () => {
    const h = setup()
    const progress = vi.fn()
    const result = importVideoFile(video(), progress, h.deps)
    const sent = h.withFile[0]
    expect(sent.message.type).toBe('stagecue:projector:import')
    expect(sent.file.name).toBe('Formatura.MP4')
    const fileName = sent.message.fileName as string
    expect(fileName).toMatch(/^[A-Za-z0-9_-]{1,64}\.mp4$/)
    h.send({ type: 'stagecue:projector:import-progress', id: sent.message.id, fraction: 0.5 })
    h.send({ type: 'stagecue:projector:import-done', id: sent.message.id, fileName, size: 3 })
    await expect(result).resolves.toEqual({ fileName, size: 3 })
    expect(progress).toHaveBeenCalledWith(0.5)
    expect(h.listeners()).toBe(0)
  })

  it('rejects with host message on import-error', async () => {
    const h = setup()
    const result = importVideoFile(video('a.webm'), undefined, h.deps)
    const id = h.withFile[0].message.id
    h.send({ type: 'stagecue:projector:import-error', id, message: 'Sem espaço no disco: faltam 12 MB.' })
    await expect(result).rejects.toThrow('Sem espaço no disco: faltam 12 MB.')
    expect(h.listeners()).toBe(0)
  })

  it('ignores other ids', async () => {
    const h = setup()
    const progress = vi.fn()
    let settled = false
    const result = importVideoFile(video(), progress, h.deps).finally(() => (settled = true))
    const { id, fileName } = h.withFile[0].message
    h.send({ type: 'stagecue:projector:import-progress', id: 'outro', fraction: 0.3 })
    h.send({ type: 'stagecue:projector:import-done', id: 'outro', fileName: 'x.mp4', size: 9 })
    h.send({ type: 'stagecue:projector:import-error', id: 'outro', message: 'erro' })
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(progress).not.toHaveBeenCalled()
    h.send({ type: 'stagecue:projector:import-done', id, fileName, size: 3 })
    await expect(result).resolves.toEqual({ fileName, size: 3 })
  })

  it('refuses a file that is not a video without posting', async () => {
    const h = setup()
    await expect(importVideoFile(video('foto.jpg'), undefined, h.deps)).rejects.toThrow(/MP4/)
    expect(h.withFile).toHaveLength(0)
  })

  it('mediaUrl encodes the file name under MEDIA_ORIGIN', () => {
    expect(MEDIA_ORIGIN).toBe('https://midia.stagecue.example/')
    expect(mediaUrl('abc-1.mp4')).toBe('https://midia.stagecue.example/abc-1.mp4')
    expect(mediaUrl('a b#?.mp4')).toBe('https://midia.stagecue.example/a%20b%23%3F.mp4')
  })

  it('listMediaFiles asks the host and resolves with the set', async () => {
    const h = setup()
    const result = listMediaFiles(h.deps)
    expect(h.posts).toEqual([{ type: 'stagecue:projector:media-list' }])
    h.send({ type: 'stagecue:projector:media', files: ['a.mp4', 'b.mov', 7] })
    await expect(result).resolves.toEqual(new Set(['a.mp4', 'b.mov']))
    expect(h.listeners()).toBe(0)
  })

  it('requestMediaCleanup posts the keep list', () => {
    const h = setup()
    requestMediaCleanup(new Set(['a.mp4']), h.deps)
    expect(h.posts).toEqual([{ type: 'stagecue:projector:cleanup', keep: ['a.mp4'] }])
  })
})
