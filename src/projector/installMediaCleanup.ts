import { isDesktopApp } from '../app/desktopBridge'
import type { Project } from '../domain/types'
import { getProject, listProjects } from '../persistence/projectRepo'
import { requestMediaCleanup } from './mediaBridge'
import { runMediaCleanup } from './mediaCleanup'

/** Todos os eventos; um que não abre (`null`) derruba a leitura: os vídeos dele ficariam sem dono e seriam apagados. */
async function readAllProjects(): Promise<Project[]> {
  const projects: Project[] = []
  for (const summary of await listProjects()) {
    const project = await getProject(summary.id)
    if (!project) throw new Error(`evento ${summary.id} ilegível`)
    projects.push(project)
  }
  return projects
}

/** Depois que o app terminou de abrir: limpa a pasta "midia". Só no app de Windows. */
export function startMediaCleanup(): Promise<void> {
  if (!isDesktopApp()) return Promise.resolve()
  return runMediaCleanup({ allProjects: readAllProjects, cleanup: (keep) => requestMediaCleanup(keep) })
}
