import { AudioEngine } from '../audio/AudioEngine'
import { PREVIEW_PREFIX } from '../audio/decisions'
import { createCue } from '../domain/defaults'
import type { AssetMeta, Cue, Pad, Project } from '../domain/types'
import { fitsCueList, libraryAssetName, libraryCategory, type LibrarySound } from '../library/catalog'
import { forgetLibraryAudio, loadLibraryAudio } from '../library/libraryAudio'
import { AssetImportError, importGeneratedAudio } from '../services/assetService'
import { songFieldsOnReplace } from '../services/songTags'
import { usePlaybackStore } from '../store/playbackStore'
import { useProjectStore } from '../store/projectStore'
import type { LibraryTarget } from '../store/uiStore'

// Ações da biblioteca de efeitos: a prévia (pela PreviewOutput, que respeita o fone da prévia) e o
// "Usar", que grava o som no evento como qualquer áudio importado (vai nas cópias de segurança) e
// o põe num efeito ou no fim do roteiro, num passo só de Desfazer.

/** Prefixo dos áudios da prévia no registro do motor: nunca colide com os ids dos áudios do evento. */
const PREVIEW_ASSET = 'biblioteca:'

const previewAssetId = (sound: LibrarySound): string => `${PREVIEW_ASSET}${sound.id}`

/** Id (cueId) do canal da prévia de um som: a janela usa para mostrar "Parar". */
export const libraryPreviewId = (sound: LibrarySound): string => `${PREVIEW_PREFIX}${previewAssetId(sound)}`

const isLibraryPreview = (cueId: string): boolean => cueId.startsWith(`${PREVIEW_PREFIX}${PREVIEW_ASSET}`)

/** Cada pedido de prévia ganha um número: outra prévia ou "Parar" no meio da geração cancela a anterior. */
let previewRequest = 0
/** Prévias pedidas que ainda não começaram (gerando o som ou abrindo o fone). */
let previewsStarting = 0
/** Áudios da prévia postos no registro do motor (saem quando a janela fecha). */
const previewAssets = new Set<string>()

/** Faixa temporária que a prévia toca: o som inteiro, do começo, como está. */
function previewCue(sound: LibrarySound): Cue {
  const id = previewAssetId(sound)
  return createCue({ id, assetId: id, name: sound.name, fadeOut: 0.5 })
}

/**
 * Toca o som inteiro na prévia (substitui a que estiver tocando). Sai onde sai a prévia do editor:
 * nas caixas do evento ou no fone escolhido em Ajustes de áudio. Motor desligado: o motor avisa.
 */
export async function previewLibrarySound(sound: LibrarySound): Promise<void> {
  const request = ++previewRequest
  previewsStarting++
  try {
    const audio = await loadLibraryAudio(sound)
    if (request !== previewRequest) return
    const engine = AudioEngine.get()
    const assetId = previewAssetId(sound)
    // O registro esquece tudo ao trocar de evento: confere antes de cada prévia.
    if (!engine.registry.hasBlob(assetId)) engine.registry.setBlob(assetId, audio.blob, audio.duration)
    previewAssets.add(assetId)
    // Um pouco além da duração: a prévia vai até o fim do arquivo, sem cortar a cauda.
    await engine.previewCue(previewCue(sound), 'start', audio.duration + 1)
  } finally {
    previewsStarting--
  }
}

/**
 * Para a prévia da biblioteca e desiste da que ainda está começando. A prévia do editor do efeito
 * (embaixo da janela) só para se uma da biblioteca estiver no caminho: é a mesma saída de prévia.
 */
export function stopLibraryPreview(): void {
  previewRequest++
  const playing = usePlaybackStore.getState().engine.channels.some((ch) => isLibraryPreview(ch.cueId))
  if (playing || previewsStarting > 0) AudioEngine.get().stopPreview()
}

/** A janela fechou: para a prévia, tira os áudios dela do motor e esquece os sons prontos (memória). */
export function releaseLibrary(): void {
  stopLibraryPreview()
  const { registry } = AudioEngine.get()
  for (const assetId of previewAssets) registry.removeAsset(assetId)
  previewAssets.clear()
  forgetLibraryAudio()
}

/** Resultado do "Usar": o áudio gravado e onde ele entrou. */
export type LibraryUse = { asset: AssetMeta } & ({ kind: 'pad'; pad: Pad } | { kind: 'cue'; cue: Cue })

/**
 * O "Usar" ainda vale? A janela não fechou (`signal`) e o evento é o do começo. Conferido depois de cada
 * espera e antes de pôr o som; se não vale, desiste sem pôr nada.
 */
function ensureStillWanted(sound: LibrarySound, projectId: string, signal: AbortSignal | undefined): void {
  const refuse = (reason: string): never => {
    throw new AssetImportError(`“${sound.name}” não entrou: ${reason}`)
  }
  if (signal?.aborted) refuse('a biblioteca foi fechada')
  if (useProjectStore.getState().project?.id !== projectId) refuse('o evento foi trocado')
}

/**
 * "Usar": grava o som no evento aberto (importGeneratedAudio: IndexedDB, cópias de segurança, medição)
 * e o põe no destino com o nome dele, num passo só de Desfazer. No efeito existente troca o áudio e o
 * nome (o resto fica); no slot vazio cria o efeito com a cor da categoria; no roteiro, uma faixa no fim.
 * `signal`: a janela que pediu fechou. Fechou ou trocou de evento no meio: recusa.
 */
export async function assignLibrarySound(sound: LibrarySound, target: LibraryTarget, signal?: AbortSignal): Promise<LibraryUse> {
  const projectId = useProjectStore.getState().project?.id
  if (!projectId) throw new AssetImportError('Nenhum evento aberto')
  // A passagem de som não vai para o roteiro (a janela aberta por ele nem mostra): ver `padOnly`.
  if (target.kind === 'cue' && !fitsCueList(sound)) throw new AssetImportError(`“${sound.name}” fica só na mesa de efeitos`)
  ensureStillWanted(sound, projectId, signal)
  const audio = await loadLibraryAudio(sound)
  ensureStillWanted(sound, projectId, signal)
  const asPad = target.kind === 'pad'
  const asset = await importGeneratedAudio(audio.blob, libraryAssetName(sound), { asPad, duration: audio.duration })
  ensureStillWanted(sound, projectId, signal)
  const store = useProjectStore.getState()
  if (target.kind === 'cue') {
    // A lista do clique (a aba pode ter mudado durante o download); se ela sumiu, o addCue usa a primeira.
    const cue = store.addCue({ assetId: asset.id, name: sound.name, listId: target.listId })
    if (!cue) throw new AssetImportError('Nenhum evento aberto')
    return { asset, kind: 'cue', cue }
  }
  // Efeito toca de AudioBuffer: já decodifica (ou na ativação do áudio).
  AudioEngine.get().preparePads([asset.id])
  const existing = store.project?.pads.some((p) => p.bank === target.bank && p.slot === target.slot)
  // No efeito existente o corte volta ao arquivo inteiro, até no efeito sem áudio (que guarda o corte
  // para o mesmo arquivo escolhido de novo): um som da biblioteca nunca é o arquivo de antes. A biblioteca
  // só tem efeitos prontos, nunca repertório: título, autores e a chave do ECAD da música de antes saem.
  const patch: Partial<Pad> = existing
    ? { assetId: asset.id, name: sound.name, trimIn: 0, trimOut: null, ...songFieldsOnReplace(null), ecad: false }
    : { ...libraryCategory(sound.category).pad, assetId: asset.id, name: sound.name }
  const pad = store.setPad(target.bank, target.slot, patch)
  if (!pad) throw new AssetImportError('Este lugar da mesa de efeitos não existe')
  return { asset, kind: 'pad', pad }
}

/** O aviso do som que entrou no roteiro: com mais de uma lista, diz em qual. */
export function libraryCueToast(name: string, project: Pick<Project, 'lists'>, listId: string): string {
  if (project.lists.length <= 1) return `“${name}” entrou no fim do roteiro.`
  const list = project.lists.find((l) => l.id === listId) ?? project.lists[0]
  return `“${name}” entrou no fim da lista «${list.name.trim() || 'Lista'}».`
}
