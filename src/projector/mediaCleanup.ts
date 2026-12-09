import type { Project } from '../domain/types'
import { videoFilesOf } from '../domain/screen'

// Limpeza da pasta "midia" ao abrir o app: vídeo que nenhum evento usa mais só ocupa disco. Quem apaga é o app
// de Windows (só o que não está na lista e tem mais de 2 min, e cópias paradas pela metade); aqui só se diz o que fica.

/** Arquivos da pasta "midia" que algum dos eventos usa (linhas de vídeo e vídeos em loop presos às músicas). */
export function filesInUse(projects: readonly Project[]): Set<string> {
  const files = new Set<string>()
  for (const project of projects) for (const file of videoFilesOf(project)) files.add(file)
  return files
}

export interface MediaCleanupDeps {
  /** Todos os eventos do banco. Se algum não puder ser lido, deve falhar: não dá para saber o que ele usa. */
  allProjects(): Promise<Project[]>
  cleanup(keep: Iterable<string>): void
}

/** Pede a limpeza com a lista completa do que fica. Qualquer falha ao ler os eventos = não limpa nada. */
export async function runMediaCleanup(deps: MediaCleanupDeps): Promise<void> {
  let projects: Project[]
  try {
    projects = await deps.allProjects()
  } catch (err) {
    console.warn('[GoStage] limpeza da pasta de vídeos adiada', err)
    return
  }
  deps.cleanup(filesInUse(projects))
}

/**
 * Abre a última sessão (`restore`) e só depois limpa a pasta "midia" (`clean`). A limpeza roda fora da
 * abertura: uma falha dela vai só para o console e nunca troca o app pela tela de erro do banco (`fail`).
 */
export function restoreThenCleanMedia(
  restore: () => Promise<void>,
  clean: () => Promise<void>,
  fail: (reason: string) => void,
): Promise<void> {
  return restore().then(
    () => {
      void Promise.resolve()
        .then(clean)
        .catch((err: unknown) => console.warn('[GoStage] a limpeza da pasta de vídeos falhou', err))
    },
    (err: unknown) => fail(err instanceof Error ? err.message : String(err)),
  )
}
