import { isVideoCue } from '../domain/screen'
import type { Cue, VideoRef } from '../domain/types'
import type { AssetRegistry } from './AssetRegistry'

// De onde vem o som de uma linha do roteiro: um áudio do banco (Blob, chave = assetId) ou um vídeo da
// pasta "midia" do app (URL fixa, chave = 'video:' + arquivo). O motor toca os dois pelo mesmo caminho.

const VIDEO_PREFIX = 'video:'
/** Quanto esperar a lista da pasta "midia" ao abrir o evento antes de seguir sem ela (ms). */
const MEDIA_LIST_TIMEOUT_MS = 5000

/** Chave da mídia no motor (`null` = a linha não tem arquivo). O áudio vence o vídeo. */
export function mediaKeyOf(cue: Cue): string | null {
  return cue.assetId ?? (cue.video ? videoKey(cue.video.file) : null)
}

/** Chave no motor de um vídeo da pasta "midia". */
export const videoKey = (fileName: string): string => VIDEO_PREFIX + fileName

/** A chave é de um vídeo da pasta "midia" (toca num <video>, não num <audio>)? */
export const isVideoKey = (key: string): boolean => key.startsWith(VIDEO_PREFIX)

/** A linha tem arquivo e o motor o tem neste computador? */
export function hasPlayableMedia(cue: Cue, registry: AssetRegistry): boolean {
  const key = mediaKeyOf(cue)
  return key !== null && registry.hasSource(key)
}

/**
 * Situação do arquivo de uma linha para a tela: `ready` (áudio do banco, ou vídeo que está neste computador),
 * `missingVideo` (vídeo que o motor não tem: outro computador ou arquivo apagado) ou `none` (sem arquivo).
 */
export function rowMedia(cue: Cue, registry: Pick<AssetRegistry, 'hasSource'>): 'ready' | 'missingVideo' | 'none' {
  if (cue.assetId !== null) return 'ready'
  if (!cue.video) return 'none'
  return registry.hasSource(videoKey(cue.video.file)) ? 'ready' : 'missingVideo'
}

/** Situação do arquivo de uma linha (`rowMedia`). */
export type RowMedia = ReturnType<typeof rowMedia>

/** Aviso da linha que o TOCAR (ou a emenda) pulou: sem arquivo, ou vídeo que não está neste computador. */
export function skippedMediaText(cue: Cue, media: RowMedia): string {
  return media === 'missingVideo' ? `"${cue.name}": o vídeo não está neste computador e foi pulado` : `"${cue.name}" não tem áudio e foi pulada`
}

/** Aviso do TOCAR numa linha cujo arquivo o motor não tem. */
export function missingMediaText(cue: Cue): string {
  return cue.assetId === null && cue.video ? `"${cue.name}": o vídeo não está neste computador` : `"${cue.name}" não tem arquivo de áudio`
}

type EndListener = (cueId: string, channelId: string, cut: boolean) => void

/** Quem ouve o fim dos disparos do roteiro (além do Esperar pelo fim): todos são chamados. */
export function createEndListeners(): { add(fn: EndListener): () => void; emit: EndListener } {
  const listeners = new Set<EndListener>()
  return {
    add: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    emit: (cueId, channelId, cut) => {
      for (const fn of listeners) fn(cueId, channelId, cut)
    },
  }
}

/** Vídeos que o evento usa: linhas de vídeo com som e imagens de vídeo presas a músicas. */
function videosOf(cues: readonly Cue[]): VideoRef[] {
  const refs: VideoRef[] = []
  for (const cue of cues) {
    if (isVideoCue(cue) && cue.video) refs.push(cue.video)
    if (cue.screen?.kind === 'video') refs.push(cue.screen.video)
  }
  return refs
}

export interface RegisterVideosOptions {
  /** Arquivos da pasta "midia" (só no app de Windows); `null` = navegador, nenhum vídeo toca. */
  list: (() => Promise<Set<string>>) | null
  url(fileName: string): string
}

/** Vídeo do evento pronto para o motor: chave, URL na pasta "midia" e duração (s). */
export interface VideoSource {
  key: string
  url: string
  duration: number
}

/**
 * Ao abrir o evento: os vídeos que ele usa e estão na pasta "midia". Se o app não responder em 5 s
 * (ou a lista falhar), todos entram (na dúvida, tenta tocar: arquivo faltando falha como mídia ilegível).
 */
export async function findProjectVideos(cues: readonly Cue[], opts: RegisterVideosOptions): Promise<VideoSource[]> {
  const refs = videosOf(cues)
  if (refs.length === 0 || !opts.list) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MEDIA_LIST_TIMEOUT_MS)
  })
  const present = await Promise.race([opts.list().catch(() => null), timeout]).finally(() => clearTimeout(timer))
  return refs
    .filter((ref) => !present || present.has(ref.file))
    .map((ref) => ({ key: videoKey(ref.file), url: opts.url(ref.file), duration: ref.duration }))
}

/** Entrega ao motor as URLs dos vídeos do evento. */
export function registerVideos(registry: AssetRegistry, sources: readonly VideoSource[]): void {
  for (const source of sources) registry.setUrl(source.key, source.url, source.duration)
}

/** `findProjectVideos` + `registerVideos`. */
export async function registerProjectVideos(registry: AssetRegistry, cues: readonly Cue[], opts: RegisterVideosOptions): Promise<void> {
  registerVideos(registry, await findProjectVideos(cues, opts))
}
