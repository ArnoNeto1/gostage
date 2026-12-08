import type { Project } from '../domain/types'

// Desfazer/Refazer do evento aberto (funções puras, testadas em tests/history.test.ts).
// Cada passo guarda como o evento estava ANTES da edição. Como o projeto é imutável e as listas
// são compartilhadas entre versões, guardar 50 "antes" custa pouco.

/** Passos guardados por evento (passou disso, o mais antigo sai). */
export const HISTORY_LIMIT = 50

/** Mudanças seguidas no mesmo alvo/campo com menos que isto entre si viram um passo só (ms). */
export const GROUP_WINDOW_MS = 1000

/** O que Desfazer/Refazer devolvem: roteiro (faixas e listas), efeitos, nome e ajustes do evento. */
export type EditableContent = Pick<Project, 'name' | 'cues' | 'lists' | 'pads' | 'settings'>

/** Um passo: o nome da edição (dica e aviso) e o evento como estava antes dela. */
export interface HistoryStep {
  label: string
  before: EditableContent
}

export interface EditHistory {
  /** Passos para desfazer; o último é o mais recente. */
  past: readonly HistoryStep[]
  /** Passos para refazer; o último é o próximo. */
  future: readonly HistoryStep[]
  /** Alvo/campo do último passo enquanto ele ainda junta mudanças seguidas (slider, digitação). */
  open: { key: string; at: number } | null
}

/**
 * Descrição de uma edição. `key` identifica alvo e campo de uma edição contínua (ex.: o volume de
 * uma faixa); sem `key`, a edição é sempre um passo próprio.
 */
export interface EditInfo {
  label: string
  key?: string
}

export const EMPTY_HISTORY: EditHistory = { past: [], future: [], open: null }

export function contentOf(project: Project): EditableContent {
  return { name: project.name, cues: project.cues, lists: project.lists, pads: project.pads, settings: project.settings }
}

/**
 * Registra uma edição: vira um passo novo, ou continua o passo aberto se é o mesmo alvo/campo com
 * menos de 1 s desde a mudança anterior (o "antes" fica o do começo da arrastada ou da digitação).
 * Edição nova apaga o que havia para refazer.
 */
export function recordEdit(history: EditHistory, before: EditableContent, edit: EditInfo, now: number): EditHistory {
  const { open } = history
  if (edit.key !== undefined && open?.key === edit.key && now - open.at < GROUP_WINDOW_MS && history.past.length > 0) {
    return { past: history.past, future: [], open: { key: edit.key, at: now } }
  }
  const past = [...history.past, { label: edit.label, before }].slice(-HISTORY_LIMIT)
  return { past, future: [], open: edit.key === undefined ? null : { key: edit.key, at: now } }
}

/** Resultado de desfazer ou refazer: o histórico novo, o conteúdo a pôr no evento e o nome do passo. */
export interface HistoryMove {
  history: EditHistory
  restore: EditableContent
  label: string
}

/** Desfaz o passo mais recente (`null` se não há). O estado atual vai para a pilha de refazer. */
export function undoStep(history: EditHistory, current: EditableContent): HistoryMove | null {
  const step = history.past.at(-1)
  if (!step) return null
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, { label: step.label, before: current }],
      open: null,
    },
    restore: step.before,
    label: step.label,
  }
}

/** Refaz o último passo desfeito (`null` se não há). O estado atual volta para a pilha de desfazer. */
export function redoStep(history: EditHistory, current: EditableContent): HistoryMove | null {
  const step = history.future.at(-1)
  if (!step) return null
  return {
    history: {
      past: [...history.past, { label: step.label, before: current }].slice(-HISTORY_LIMIT),
      future: history.future.slice(0, -1),
      open: null,
    },
    restore: step.before,
    label: step.label,
  }
}

/**
 * Põe o conteúdo de um passo no evento. O volume Geral fica como está: é operação ao vivo, não
 * edição, e desfazer uma edição nunca pode mexer no volume da sala.
 */
export function applyContent(project: Project, content: EditableContent): Project {
  const { masterVolume } = project.settings
  const settings =
    content.settings.masterVolume === masterVolume ? content.settings : { ...content.settings, masterVolume }
  return { ...project, name: content.name, cues: content.cues, lists: content.lists, pads: content.pads, settings }
}
