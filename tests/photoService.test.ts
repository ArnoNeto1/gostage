import { describe, expect, it } from 'vitest'
import { PHOTO_ACCEPT_ATTR, isPhotoFile } from '../src/domain/screen'
import type { AssetRecord } from '../src/domain/types'
import { AssetImportError } from '../src/services/assetService'
import { fitWithin, importPhotoFile, importPhotoFiles, type PhotoDeps } from '../src/services/photoService'

function fakeDeps(puts: AssetRecord[] = []): PhotoDeps {
  return {
    decode: async () => ({ width: 4000, height: 3000, draw: () => undefined }),
    encode: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    put: async (record) => {
      puts.push(record)
    },
    projectId: () => 'p1',
    register: () => undefined,
    publish: () => undefined,
  }
}

describe('fitWithin', () => {
  it('reduz 4000x3000 para 1440x1080', () => expect(fitWithin(4000, 3000)).toEqual({ width: 1440, height: 1080 }))
  it('não amplia foto pequena', () => expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 }))
  it('retrato 1080x1920 vira 608x1080', () => expect(fitWithin(1080, 1920)).toEqual({ width: 608, height: 1080 }))
  it('nunca passa de 1 pixel', () => expect(fitWithin(10000, 1)).toEqual({ width: 1920, height: 1 }))
})

describe('isPhotoFile', () => {
  it('aceita jpg, jpeg, png e webp; recusa heic', () => {
    for (const n of ['a.jpg', 'a.JPEG', 'a.png', 'a.webp']) expect(isPhotoFile(new File(['x'], n))).toBe(true)
    expect(isPhotoFile(new File(['x'], 'a.heic'))).toBe(false)
    expect(PHOTO_ACCEPT_ATTR).toContain('.webp')
  })
})

describe('importPhotoFile', () => {
  it('recusa .heic com a frase combinada', async () => {
    const err = await importPhotoFile(new File(['x'], 'foto.heic'), fakeDeps()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AssetImportError)
    expect((err as Error).message).toBe('"foto.heic": não é uma foto aceita (JPG, PNG ou WebP).')
  })

  it('grava jpeg com duração 0 e sem loudness', async () => {
    const puts: AssetRecord[] = []
    const meta = await importPhotoFile(new File(['x'], 'foto.png'), fakeDeps(puts))
    expect(puts).toHaveLength(1)
    expect(meta).toMatchObject({ projectId: 'p1', mimeType: 'image/jpeg', duration: 0, loudness: null, name: 'foto.png' })
  })

  it('foto que não abre vira erro em português', async () => {
    const deps = { ...fakeDeps(), decode: async () => Promise.reject(new Error('x')) }
    await expect(importPhotoFile(new File(['x'], 'a.jpg'), deps)).rejects.toThrow('"a.jpg": não deu para abrir a foto.')
  })
})

describe('importPhotoFiles', () => {
  it('ordena foto2 antes de foto10', async () => {
    const puts: AssetRecord[] = []
    const files = ['foto10.jpg', 'foto2.jpg', 'foto1.jpg'].map((n) => new File(['x'], n))
    const metas = await importPhotoFiles(files, undefined, fakeDeps(puts))
    expect(metas.map((m) => m.name)).toEqual(['foto1.jpg', 'foto2.jpg', 'foto10.jpg'])
  })
})
