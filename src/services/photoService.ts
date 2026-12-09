import { AudioEngine } from '../audio/AudioEngine'
import { isPhotoFile } from '../domain/screen'
import type { AssetMeta, AssetRecord } from '../domain/types'
import { newId } from '../lib/ids'
import { putAsset, toAssetMeta } from '../persistence/assetRepo'
import { useProjectStore } from '../store/projectStore'
import { AssetImportError } from './assetService'

const MAX_W = 1920
const MAX_H = 1080
const JPEG_QUALITY = 0.9

/** Cabe em 1920×1080 sem ampliar e sem mudar a proporção (inteiros, no mínimo 1). */
export function fitWithin(w: number, h: number, maxW = MAX_W, maxH = MAX_H): { width: number; height: number } {
  const scale = Math.min(1, maxW / w, maxH / h)
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

/** Foto lida: tamanho original e como desenhá-la no tamanho de saída. */
export interface DecodedPhoto {
  width: number
  height: number
  draw: (width: number, height: number) => unknown
}

/** Partes que dependem do navegador (os testes trocam). */
export interface PhotoDeps {
  decode: (file: File) => Promise<DecodedPhoto>
  encode: (decoded: DecodedPhoto, size: { width: number; height: number }) => Promise<Blob>
  put: (record: AssetRecord) => Promise<void>
  projectId: () => string | null
  register: (id: string, blob: Blob) => void
  publish: (meta: AssetMeta) => void
}

const browserDeps: PhotoDeps = {
  decode: async (file) => {
    const bitmap = await createImageBitmap(file)
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (width, height) => {
        const canvas = new OffscreenCanvas(width, height)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('sem canvas')
        ctx.drawImage(bitmap, 0, 0, width, height)
        bitmap.close()
        return canvas
      },
    }
  },
  encode: async (decoded, size) => {
    const canvas = decoded.draw(size.width, size.height) as OffscreenCanvas | undefined
    if (!canvas) throw new Error('sem canvas')
    return canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })
  },
  put: putAsset,
  projectId: () => useProjectStore.getState().project?.id ?? null,
  register: (id, blob) => AudioEngine.get().registry.setBlob(id, blob, 0),
  publish: (meta) => useProjectStore.getState().upsertAsset(meta),
}

/** Importa uma foto para o evento aberto: valida → reduz para 1920×1080 → JPEG 0,9 → banco → motor → store. */
export async function importPhotoFile(file: File, deps: PhotoDeps = browserDeps): Promise<AssetMeta> {
  const projectId = deps.projectId()
  if (!projectId) throw new AssetImportError('Nenhum evento aberto')
  if (!isPhotoFile(file)) throw new AssetImportError(`"${file.name}": não é uma foto aceita (JPG, PNG ou WebP).`)
  let blob: Blob
  try {
    const decoded = await deps.decode(file)
    blob = await deps.encode(decoded, fitWithin(decoded.width, decoded.height))
  } catch {
    throw new AssetImportError(`"${file.name}": não deu para abrir a foto.`)
  }
  const record: AssetRecord = {
    id: newId(),
    projectId,
    name: file.name,
    mimeType: 'image/jpeg',
    size: blob.size,
    duration: 0,
    createdAt: Date.now(),
    loudness: null,
    waveform: null,
    blob,
  }
  await deps.put(record)
  if (deps.projectId() !== projectId) {
    throw new AssetImportError(`"${file.name}" não entrou: o evento foi trocado durante a importação`)
  }
  deps.register(record.id, blob)
  const meta = toAssetMeta(record)
  deps.publish(meta)
  return meta
}

/** Importa várias fotos na ordem natural do nome (foto2 antes de foto10). */
export async function importPhotoFiles(
  files: File[],
  onProgress?: (done: number, total: number) => void,
  deps: PhotoDeps = browserDeps,
): Promise<AssetMeta[]> {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }))
  const metas: AssetMeta[] = []
  for (const file of sorted) {
    metas.push(await importPhotoFile(file, deps))
    onProgress?.(metas.length, sorted.length)
  }
  return metas
}
