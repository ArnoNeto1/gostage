import type { Cue, CueScreen, Project, VideoRef } from './types'

// Telão: regras puras do que vai na tela (vídeo com som, imagem presa à música, fotos e tela fixa).
// Ler de fora (banco, cópia de segurança), normalizar e listar o que o evento usa. Quem mostra é outra camada.

/** Segundos de cada foto da Sequência de fotos. */
export const SLIDE_SECONDS = { min: 2, max: 60, default: 5 } as const
/** Fusão de toda troca no telão (ms). */
export const PHOTO_FADE_MS = 500
/** Fusão entre as fotos de uma sequência (ms). */
export const SLIDE_FADE_MS = 1000
/** Fotos de uma sequência, no máximo. */
export const MAX_SLIDES = 300

/** O mesmo nome que o app Windows aceita na pasta `midia` (desktop/Projector/MediaStore.cs). */
const VIDEO_FILE = /^[A-Za-z0-9_-]{1,64}\.(mp4|m4v|mov|webm)$/
const ID_MAX = 100

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Id de foto vindo de fora: texto de 1 a 100 caracteres; senão `null`. */
export function sanitizePhotoId(raw: unknown): string | null {
  return typeof raw === 'string' && raw !== '' && raw.length <= ID_MAX ? raw : null
}

/** Linha de vídeo com som (não um passo). */
export const isVideoCue = (cue: Cue): boolean => cue.video !== undefined && cue.step === undefined

/** Referência a vídeo vinda de fora; nome fora da regra da pasta `midia` = `undefined` (a linha fica sem vídeo). */
export function sanitizeVideoRef(raw: unknown): VideoRef | undefined {
  if (!isObj(raw) || typeof raw.file !== 'string' || !VIDEO_FILE.test(raw.file)) return undefined
  const duration = typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0 ? raw.duration : 0
  return { file: raw.file, duration }
}

/** Imagem presa à música vinda de fora; qualquer coisa estranha = `undefined` (nada no telão). */
export function sanitizeCueScreen(raw: unknown): CueScreen | undefined {
  if (!isObj(raw)) return undefined
  if (raw.kind === 'photo') {
    const assetId = sanitizePhotoId(raw.assetId)
    return assetId ? { kind: 'photo', assetId } : undefined
  }
  if (raw.kind === 'video') {
    const video = sanitizeVideoRef(raw.video)
    return video ? { kind: 'video', video } : undefined
  }
  return undefined
}

/**
 * Campos do telão de uma linha lida de fora, prontos para espalhar na cue: passo não tem nenhum;
 * vídeo com som não tem imagem presa. Ausentes = sem as chaves (evento de versão anterior fica igual).
 */
export function sanitizeCueScreenFields(raw: Obj, isStep: boolean): Pick<Cue, 'video' | 'screen'> {
  if (isStep) return {}
  const video = sanitizeVideoRef(raw.video)
  if (video) return { video }
  const screen = sanitizeCueScreen(raw.screen)
  return screen ? { screen } : {}
}

/** Linha de vídeo: sem Loop, Repetir trecho, Troca inteligente nem imagem presa. Outra linha volta igual. */
export function normalizeVideoCue(cue: Cue): Cue {
  if (!isVideoCue(cue)) return cue
  const { screen: _screen, ...rest } = cue
  return { ...rest, loop: false, vamp: false, smartFollow: false }
}

/** Ids das fotos que o evento usa (linhas Foto, Sequência, imagem presa e tela fixa), cada um uma vez. */
export function screenAssetIds(project: Project): string[] {
  const ids = new Set<string>()
  for (const cue of project.cues) {
    if (cue.step?.kind === 'photo' && cue.step.assetId) ids.add(cue.step.assetId)
    if (cue.step?.kind === 'slideshow') for (const id of cue.step.assetIds) ids.add(id)
    if (cue.screen?.kind === 'photo') ids.add(cue.screen.assetId)
  }
  if (project.settings.screenImageId) ids.add(project.settings.screenImageId)
  return [...ids]
}

/** Arquivos da pasta `midia` que o evento usa (vídeos com som e vídeos em loop presos), cada um uma vez. */
export function videoFilesOf(project: Project): string[] {
  const files = new Set<string>()
  for (const cue of project.cues) {
    if (cue.video) files.add(cue.video.file)
    if (cue.screen?.kind === 'video') files.add(cue.screen.video.file)
  }
  return [...files]
}

/** A linha com os ids das fotos trocados por `map` (importar a cópia). Sem foto = a mesma linha. */
export function remapScreenAssets(cue: Cue, map: (id: string) => string): Cue {
  if (cue.step?.kind === 'photo' && cue.step.assetId) return { ...cue, step: { ...cue.step, assetId: map(cue.step.assetId) } }
  if (cue.step?.kind === 'slideshow') return { ...cue, step: { ...cue.step, assetIds: cue.step.assetIds.map(map) } }
  if (cue.screen?.kind === 'photo') return { ...cue, screen: { kind: 'photo', assetId: map(cue.screen.assetId) } }
  return cue
}

/** Tem algo do telão (versão 8 da cópia de segurança). */
export function usesScreen(project: Project): boolean {
  return (
    project.settings.screenImageId !== null ||
    project.cues.some((cue) => cue.video !== undefined || cue.screen !== undefined || cue.step?.kind === 'photo' || cue.step?.kind === 'slideshow')
  )
}

/** Fotos aceitas no telão. */
export const PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const
/** Atributo `accept` do seletor de fotos. */
export const PHOTO_ACCEPT_ATTR = PHOTO_EXTENSIONS.join(',')

/** O arquivo tem extensão de foto aceita (JPG, PNG ou WebP). */
export function isPhotoFile(file: Pick<File, 'name'>): boolean {
  const name = file.name.toLowerCase()
  return PHOTO_EXTENSIONS.some((ext) => name.endsWith(ext))
}

/** Vídeos aceitos no telão (os mesmos que o app de Windows copia para a pasta `midia`). */
export const SCREEN_VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm'] as const
/** Atributo `accept` do seletor de vídeos do telão. */
export const SCREEN_VIDEO_ACCEPT_ATTR = SCREEN_VIDEO_EXTENSIONS.join(',')

/** O arquivo tem extensão de vídeo do telão (MP4, M4V, MOV ou WebM; o .webm no modo do som segue como áudio). */
export function isScreenVideoFile(file: Pick<File, 'name'>): boolean {
  const name = file.name.toLowerCase()
  return SCREEN_VIDEO_EXTENSIONS.some((ext) => name.endsWith(ext))
}

/** Duração (s) do arquivo da linha: a do áudio do banco ou, numa linha de vídeo, a do vídeo; 0 = desconhecida. */
export function cueMediaDuration(cue: Pick<Cue, 'assetId' | 'video'>, assets: Readonly<Record<string, { duration: number }>>): number {
  if (cue.assetId) return assets[cue.assetId]?.duration ?? 0
  return cue.video?.duration ?? 0
}

/** Começo e Fim dentro do vídeo (sem forma de onda, o editor confere): Fim depois do Começo; no fim do vídeo ou além = "até o fim". */
export function clampVideoTrim(trim: Pick<Cue, 'trimIn' | 'trimOut'>, duration: number): Pick<Cue, 'trimIn' | 'trimOut'> {
  const end = duration > 0 ? duration : Infinity
  const trimIn = Math.min(Math.max(0, trim.trimIn), Math.max(0, end - 0.1))
  const trimOut = trim.trimOut === null || trim.trimOut >= end ? null : Math.max(trim.trimOut, trimIn + 0.1)
  return { trimIn, trimOut }
}
