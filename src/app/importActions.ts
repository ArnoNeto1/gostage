import { AudioEngine } from '../audio/AudioEngine'
import { isScreenVideoFile } from '../domain/screen'
import type { PadBank } from '../domain/types'
import { importAudioFile } from '../services/assetService'
import { readSongTags, songFieldsFromTags, songFieldsOnReplace } from '../services/songTags'
import { padRef } from '../store/editLabels'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'
import { isDesktopApp } from './desktopBridge'
import { copyScreenVideo, type ScreenVideoDeps } from './screenVideo'

// Importação de arquivos do PC (botões e arrastar-e-soltar usam as mesmas ações).

const stripExtension = (name: string): string => name.replace(/\.[^.]+$/, '')
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Vídeo no roteiro: `screen` = "Vídeo no telão" (cópia na pasta "midia"); `sound` = "Só o som" (como sempre foi). */
export type VideoMode = 'screen' | 'sound'

/** Partes trocáveis da importação (os testes trocam). */
export interface ImportDeps {
  /** No app de Windows (só nele há telão). */
  desktop(): boolean
  importAudio: typeof importAudioFile
  video: ScreenVideoDeps | undefined
}

const defaultImportDeps: ImportDeps = { desktop: isDesktopApp, importAudio: importAudioFile, video: undefined }

/**
 * Importa arquivos como cues no fim de uma lista (`listId`; sem ela, a da aba aberta de agora), na ordem
 * recebida. Um arquivo ruim vira aviso e não interrompe os outros. `onProgress(null)` ao terminar.
 * `videoMode = 'screen'` (só no app): os vídeos viram linhas de vídeo do telão; os áudios entram como sempre.
 */
export async function addCuesFromFiles(
  files: readonly File[],
  onProgress?: (text: string | null) => void,
  listId: string = useUiStore.getState().activeListId,
  videoMode: VideoMode = 'sound',
  deps: ImportDeps = defaultImportDeps,
): Promise<number> {
  const projectId = useProjectStore.getState().project?.id
  // No navegador não há telão: vídeo é só o som, como hoje.
  const screen = videoMode === 'screen' && deps.desktop()
  let added = 0
  for (const [i, file] of files.entries()) {
    // Outro evento foi aberto no meio da fila: o resto dos arquivos não entra nele.
    if (useProjectStore.getState().project?.id !== projectId) break
    // "Importando 2 de 3"; "Extraindo o áudio do vídeo 2 de 3…" (a contagem antes das reticências).
    const counted = (text: string): string => {
      if (files.length <= 1) return text
      const base = text.endsWith('…') ? text.slice(0, -1) : text
      return `${base} ${i + 1} de ${files.length}${base === text ? '' : '…'}`
    }
    onProgress?.(counted('Importando'))
    try {
      // Etiquetas do arquivo original (o som do vídeo é extraído como WAV, sem elas), lidas junto
      // com a importação; falhar não barra nada (`readSongTags` nunca lança).
      const tags = readSongTags(file)
      const name = stripExtension(file.name)
      if (screen && isScreenVideoFile(file)) {
        // Vídeo no telão: a cópia para a pasta "midia" demora e mostra a porcentagem.
        const progress = (fraction: number): void =>
          onProgress?.(`${counted('Copiando o vídeo…')} ${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`)
        const video = await copyScreenVideo(file, progress, deps.video)
        const song = songFieldsFromTags(await tags)
        useProjectStore.getState().addCue({ name, video, assetId: null, listId, ...song })
      } else {
        // Vídeo: a extração do som demora e aparece no lugar de "Importando".
        const meta = await deps.importAudio(file, { onProgress: (text) => onProgress?.(counted(text)) })
        const song = songFieldsFromTags(await tags)
        useProjectStore.getState().addCue({ assetId: meta.id, name, listId, ...song })
      }
      added++
    } catch (err) {
      useUiStore.getState().pushToast('error', errorText(err))
    }
  }
  onProgress?.(null)
  return added
}

/**
 * Coloca um arquivo num slot de pad (cria o pad ou troca o áudio dele). Se o áudio do slot mudou
 * durante a importação (um som da biblioteca, outro arquivo, o efeito esvaziado), o arquivo não entra:
 * trocar só o áudio deixaria o efeito com o nome de um som e o áudio de outro. Um vídeo leva segundos.
 */
export async function assignPadFromFile(bank: PadBank, slot: number, file: File): Promise<boolean> {
  /** Áudio do slot: `undefined` = slot vazio; `null` = efeito sem áudio. */
  const audioOfSlot = (): string | null | undefined =>
    useProjectStore.getState().project?.pads.find((p) => p.bank === bank && p.slot === slot)?.assetId
  const before = audioOfSlot()
  try {
    const tags = readSongTags(file) // do arquivo original, junto com a importação
    const meta = await importAudioFile(file, { asPad: true })
    const read = await tags
    if (audioOfSlot() !== before) {
      useUiStore.getState().pushToast('warning', `"${file.name}" não entrou: o efeito ${padRef({ bank, slot })} mudou durante a importação`)
      return false
    }
    // Efeito toca de AudioBuffer: já decodifica (ou na ativação do áudio).
    AudioEngine.get().preparePads([meta.id])
    const store = useProjectStore.getState()
    const existing = store.project?.pads.find((p) => p.bank === bank && p.slot === slot)
    // Áudio novo, música nova: no efeito que já existe, as etiquetas do arquivo (ou nada) trocam o título e os autores.
    store.setPad(
      bank,
      slot,
      existing
        ? { assetId: meta.id, ...songFieldsOnReplace(read) }
        : { assetId: meta.id, name: stripExtension(file.name).slice(0, 40), ...songFieldsFromTags(read) },
    )
    return true
  } catch (err) {
    useUiStore.getState().pushToast('error', errorText(err))
    return false
  }
}

/** Esvazia um slot: para as vozes do pad e tira o pad do evento. */
export function clearPad(padId: string): void {
  AudioEngine.get().releasePad(padId)
  useProjectStore.getState().removePad(padId)
}
