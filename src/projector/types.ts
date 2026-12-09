import type { ScreenEntry } from './screenStack'

// O telão visto do controlador: mostrar, tirar, limpar e apagar. Quem implementa de verdade entra pelo
// `setProjectorController`; até lá (e nos testes) vale um que não faz nada.

export interface ProjectorController {
  /** Põe por cima no telão (a mesma entrada de novo vai para cima). */
  show(entry: ScreenEntry): void
  /** Tira do telão (acabou ou foi parada); volta o anterior ativo ou a tela fixa. */
  remove(id: string): void
  /** Parar tudo, Pânico e Abaixar e parar tudo: o telão vai para a tela fixa (`fadeMs`: a fusão; padrão 0,5 s). */
  clearAll(fadeMs?: number): void
  /** Apagar telão: liga/desliga a tela fixa por cima de tudo. */
  toggleBlank(): void
}

const NOOP: ProjectorController = {
  show: () => undefined,
  remove: () => undefined,
  clearAll: () => undefined,
  toggleBlank: () => undefined,
}

let current: ProjectorController = NOOP

/** O telão de agora. */
export const projector = (): ProjectorController => current

/** Troca o telão (`null` = volta o que não faz nada). */
export function setProjectorController(c: ProjectorController | null): void {
  current = c ?? NOOP
}
