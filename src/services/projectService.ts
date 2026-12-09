import { AudioEngine } from '../audio/AudioEngine'
import { findProjectVideos, registerVideos } from '../audio/mediaSource'
import { referencedAssetIds } from '../backup/format'
import { createProject } from '../domain/defaults'
import type { AssetRecord, Project } from '../domain/types'
import { deleteAssets, getProjectAssets, toAssetMeta } from '../persistence/assetRepo'
import { flushAutosave } from '../persistence/autosave'
import { getKv, setKv } from '../persistence/db'
import { listMediaFiles, mediaUrl } from '../projector/mediaBridge'
import { deleteProject, getProject, listProjects, saveProject } from '../persistence/projectRepo'
import { useProjectStore } from '../store/projectStore'
import { clearBufferWaveforms } from './bufferWaveforms'

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export async function refreshProjectList(): Promise<void> {
  useProjectStore.getState().setProjects(await listProjects())
}

/** Abre um evento: lê projeto e áudios, entrega os blobs ao motor e decodifica os pads. */
export async function openProject(id: string): Promise<boolean> {
  const store = useProjectStore.getState()
  await flushAutosave()
  store.beginLoading()
  try {
    const project = await getProject(id)
    if (!project) {
      store.failLoading('Evento não encontrado ou ilegível')
      return false
    }
    const records = await getProjectAssets(id)
    const used = referencedAssetIds(project)
    const loaded = records.filter((record) => used.has(record.id))
    // Vídeos do telão: tocam da pasta "midia" do app (no navegador a lista vem vazia: nenhum). Lidos antes de trocar o motor.
    const videos = await findProjectVideos(project.cues, { list: () => listMediaFiles(), url: mediaUrl })
    const engine = AudioEngine.get()
    engine.resetForProject()
    clearBufferWaveforms()
    const metas = loaded.map(toAssetMeta)
    for (const record of loaded) engine.registry.setBlob(record.id, record.blob, record.duration)
    for (const meta of metas) engine.registry.setLoudness(meta.id, meta.loudness)
    registerVideos(engine.registry, videos)
    engine.preparePads(project.pads.flatMap((pad) => (pad.assetId ? [pad.assetId] : [])))
    store.setLoadedProject(project, metas)
    await setKv('lastProjectId', id)
    await pruneUnusedAssets(records, used)
    return true
  } catch (err) {
    store.failLoading(`Falha ao abrir o evento: ${errorMessage(err)}`)
    return false
  }
}

/** Importado há menos que isto fica fora da limpeza: a cue ou o pad dele pode estar nascendo agora. */
const PRUNE_GRACE_MS = 2 * 60_000

/**
 * Áudio que nenhuma cue ou pad usa (cue excluída, áudio trocado, pad esvaziado) só ocupa disco:
 * sai do banco quando o evento é aberto. Falha aqui não atrapalha a abertura.
 */
async function pruneUnusedAssets(records: readonly AssetRecord[], used: ReadonlySet<string>): Promise<void> {
  const cutoff = Date.now() - PRUNE_GRACE_MS
  const unused = records.filter((record) => !used.has(record.id) && record.createdAt < cutoff)
  if (unused.length === 0) return
  try {
    await deleteAssets(unused.map((record) => record.id))
  } catch (err) {
    console.warn('[GoStage] falha ao limpar áudios sem uso', err)
  }
}

export async function createAndOpenProject(name: string): Promise<Project> {
  const project = createProject(name)
  await saveProject(project)
  await openProject(project.id)
  await refreshProjectList()
  return project
}

/** Apaga um evento e todos os seus áudios (grava pendências antes, para não ressuscitá-lo). */
export async function deleteProjectById(id: string): Promise<void> {
  await flushAutosave()
  const store = useProjectStore.getState()
  if (store.project?.id === id) {
    AudioEngine.get().resetForProject()
    clearBufferWaveforms()
    store.closeProject()
  }
  await deleteProject(id)
  await refreshProjectList()
}

/**
 * Ao abrir o app: reabre o último evento (ou o mais recente). Só cria um evento novo se não houver
 * nenhum. Se a abertura falhar, o erro fica à mostra, com acesso à lista de eventos, em vez de um
 * evento vazio aparecer no lugar como se o outro tivesse sumido.
 */
export async function restoreLastSession(): Promise<void> {
  await refreshProjectList()
  const list = useProjectStore.getState().projects
  if (list.length === 0) {
    await createAndOpenProject('Meu evento')
    return
  }
  const lastId = await getKv('lastProjectId')
  await openProject((list.find((p) => p.id === lastId) ?? list[0]).id)
}
