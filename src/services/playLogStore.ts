import type { PlayLogEntry } from '../app/playLog'
import { deleteKv, getKv, setKv, type KvKey } from '../persistence/db'
import { useUiStore } from '../store/uiStore'

// O registro do que tocou em cada evento fica no kv do app (`playLog:<id do evento>`), uma lista por evento.
// Gravar nunca pode atrapalhar o som: as gravações entram numa fila (uma por vez, em ordem, sem esperar
// por ninguém) e um erro só vira aviso, uma vez por sessão.

export const PLAY_LOG_FAILED = 'O registro do que tocou falhou; o som continua.'

const keyOf = (projectId: string): KvKey => `playLog:${projectId}`

let queue: Promise<void> = Promise.resolve()
let warned = false

function failed(err: unknown): void {
  console.warn('[GoStage] falha ao gravar o registro do que tocou', err)
  if (warned) return
  warned = true
  useUiStore.getState().pushToast('warning', PLAY_LOG_FAILED)
}

/** Põe uma tarefa no fim da fila. Nunca rejeita: o erro vira aviso e a fila segue. */
function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task).catch(failed)
}

/** Linha válida? Confere o formato, sem confiar no que está guardado. */
function isEntry(v: unknown): v is PlayLogEntry {
  if (typeof v !== 'object' || v === null) return false
  const e = v as Record<string, unknown>
  return (
    typeof e.id === 'string' &&
    typeof e.at === 'string' &&
    (e.kind === 'cue' || e.kind === 'pad') &&
    typeof e.refId === 'string' &&
    typeof e.title === 'string' &&
    typeof e.authors === 'string' &&
    typeof e.playedMs === 'number' &&
    Number.isFinite(e.playedMs) &&
    e.playedMs >= 0 &&
    typeof e.live === 'boolean'
  )
}

/** A lista guardada, validada linha por linha; o que não for lista vira lista vazia. */
async function load(projectId: string): Promise<PlayLogEntry[]> {
  const raw = await getKv(keyOf(projectId))
  if (!Array.isArray(raw)) return []
  return raw.filter(isEntry).map((e) => ({
    id: e.id,
    at: e.at,
    kind: e.kind,
    refId: e.refId,
    title: e.title,
    authors: e.authors,
    playedMs: e.playedMs,
    live: e.live,
  }))
}

/** Acrescenta uma linha ao fim do registro do evento (em segundo plano). */
export function appendEntry(projectId: string, entry: PlayLogEntry): void {
  enqueue(async () => {
    const list = await load(projectId)
    list.push(entry)
    await setKv(keyOf(projectId), list)
  })
}

/** Atualiza o tempo tocado de uma linha (em segundo plano). Linha que não existe mais: nada a fazer. */
export function updateEntry(projectId: string, id: string, playedMs: number): void {
  enqueue(async () => {
    const list = await load(projectId)
    const entry = list.find((e) => e.id === id)
    if (!entry) return
    entry.playedMs = playedMs
    await setKv(keyOf(projectId), list)
  })
}

/** O registro do evento, na ordem em que tocou (as gravações pendentes entram antes). */
export async function readLog(projectId: string): Promise<PlayLogEntry[]> {
  await queue
  return load(projectId)
}

/** Apaga o registro do evento (em segundo plano). */
export function deleteLog(projectId: string): void {
  enqueue(() => deleteKv(keyOf(projectId)))
}

/** As gravações pendentes (para esperar o fim delas). */
export function playLogWrites(): Promise<void> {
  return queue
}

/** Só para os testes: volta a poder avisar. */
export function resetPlayLogWarning(): void {
  warned = false
}
