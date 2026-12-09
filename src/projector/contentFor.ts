import type { ScreenEntry } from './screenStack'
import { slideIndex } from './slideshow'
import type { ScreenContent } from './view'

// O que uma entrada da pilha põe no telão. Vídeo com som: a imagem do <video> do motor (captureStream, só a
// faixa de vídeo; o som segue pelo grafo). Imagem presa: a foto ou o vídeo em loop sem som. Foto e sequência:
// a URL da foto (a da vez, pelo relógio). Sem entrada: a tela fixa (imagem do evento ou preto).

export interface ContentDeps {
  videoOf(channelId: string): HTMLVideoElement | null
  /** A imagem do vídeo em loop sem som de uma imagem presa (pelo id da entrada); `null` = não há. */
  loopStream(entryId: string): MediaStream | null
  /** URL da foto (conta uma referência); `null` = a foto não está neste computador. */
  photoUrl(assetId: string): string | null
  fixedImageId(): string | null
  now(): number
}

type Capturable = HTMLVideoElement & { captureStream?: () => MediaStream }

/** Só a imagem do vídeo do motor; `null` se ele não existe (o canal já acabou). */
function videoStream(el: HTMLVideoElement | null): MediaStream | null {
  const capture = (el as Capturable | null)?.captureStream?.()
  if (!capture) return null
  const tracks = capture.getVideoTracks()
  // Sem faixa de vídeo ainda (metadados não chegaram): a captura ganha a faixa quando ela existir.
  return tracks.length > 0 ? new MediaStream(tracks) : capture
}

/** A foto da vez de uma sequência (índice pelo relógio). */
export function slideAsset(entry: Extract<ScreenEntry, { kind: 'slideshow' }>, now: number): string | null {
  const i = slideIndex(entry.startedAt, now, entry.assetIds.length, entry.seconds)
  return i < 0 ? null : entry.assetIds[i]
}

const image = (url: string | null): ScreenContent | null => (url ? { kind: 'image', url } : null)

/**
 * O conteúdo de `entry`; `null` = a entrada não tem o que mostrar (foto fora do banco, vídeo que já acabou):
 * quem chama passa para a de baixo. Sem entrada (`null`): a tela fixa, nunca `null`.
 */
export function contentFor(entry: ScreenEntry | null, deps: ContentDeps): ScreenContent | null {
  if (entry === null) {
    const id = deps.fixedImageId()
    return (id ? image(deps.photoUrl(id)) : null) ?? { kind: 'black' }
  }
  switch (entry.kind) {
    case 'video': {
      const stream = videoStream(deps.videoOf(entry.channelId))
      return stream ? { kind: 'stream', stream } : null
    }
    case 'attached': {
      if (entry.screen.kind === 'photo') return image(deps.photoUrl(entry.screen.assetId))
      const stream = deps.loopStream(entry.id)
      return stream ? { kind: 'stream', stream } : null
    }
    case 'photo':
      return image(deps.photoUrl(entry.assetId))
    case 'slideshow': {
      const id = slideAsset(entry, deps.now())
      return id ? image(deps.photoUrl(id)) : null
    }
  }
}
