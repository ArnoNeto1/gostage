import type { Cue, Project } from '../domain/types'
import { listNames, type CheckItem } from './checklist'

// Checagem do telão: vídeo que não está neste computador (a pasta "midia" fica fora da cópia de segurança) e foto
// que não voltou com a cópia. Função pura, testada em tests/checklistVideo.test.ts.

export interface MissingRow {
  id: string
  name: string
}

export interface MissingScreenMedia {
  videos: MissingRow[]
  photos: MissingRow[]
}

export interface ScreenAvailability {
  hasVideo(file: string): boolean
  hasPhoto(assetId: string): boolean
}

const photoIdsOf = (cue: Cue): string[] => {
  if (cue.step?.kind === 'photo') return cue.step.assetId ? [cue.step.assetId] : []
  if (cue.step?.kind === 'slideshow') return cue.step.assetIds
  return cue.screen?.kind === 'photo' ? [cue.screen.assetId] : []
}

const videoFilesOfCue = (cue: Cue): string[] => [...(cue.video ? [cue.video.file] : []), ...(cue.screen?.kind === 'video' ? [cue.screen.video.file] : [])]

/** As linhas do roteiro cujo vídeo ou foto do telão não está aqui. */
export function findMissingScreenMedia(project: Pick<Project, 'cues'>, have: ScreenAvailability): MissingScreenMedia {
  const videos: MissingRow[] = []
  const photos: MissingRow[] = []
  for (const cue of project.cues) {
    const row = { id: cue.id, name: cue.name }
    if (videoFilesOfCue(cue).some((file) => !have.hasVideo(file))) videos.push(row)
    if (photoIdsOf(cue).some((id) => !have.hasPhoto(id))) photos.push(row)
  }
  return { videos, photos }
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** Itens da checagem: aparecem só quando falta algo. */
export function screenMediaItems(screen: MissingScreenMedia | undefined): CheckItem[] {
  if (!screen) return []
  const items: CheckItem[] = []
  const { videos, photos } = screen
  if (videos.length > 0) {
    items.push({
      id: 'screenMedia',
      tone: 'warn',
      title: 'Vídeos do telão',
      text: `${count(videos.length, 'vídeo não está', 'vídeos não estão')} neste computador: ${listNames(videos.map((row) => row.name))}.`,
      detail: 'Os vídeos ficam na pasta do app e não vão na cópia de segurança. Abra a linha e escolha o vídeo de novo; até lá, o TOCAR pula a linha de vídeo.',
      action: { label: 'Abrir a linha', run: { kind: 'openCue', cueId: videos[0].id } },
    })
  }
  if (photos.length > 0) {
    items.push({
      id: 'screenMediaPhoto',
      tone: 'warn',
      title: 'Fotos do telão',
      text: `${count(photos.length, 'foto não está', 'fotos não estão')} neste evento: ${listNames(photos.map((row) => row.name))}.`,
      detail: 'A imagem não veio junto do evento. Abra a linha e escolha a foto de novo.',
      action: { label: 'Abrir a linha', run: { kind: 'openCue', cueId: photos[0].id } },
    })
  }
  return items
}
