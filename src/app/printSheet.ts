import { autoEndFade, playRegion } from '../audio/decisions'
import { PAD_MODE_LABEL, TAGS } from '../domain/defaults'
import { listOf } from '../domain/lists'
import { effectiveFollow, type SequenceSource } from '../domain/sequence'
import { isStep, lineNumber, STEP_NAMES, stepLineText } from '../domain/steps'
import { cueMediaDuration } from '../domain/screen'
import type { AssetMeta, Cue, Pad, PadBank, Project } from '../domain/types'
import { formatDuration } from '../lib/time'
import { DEFAULT_KEYMAP, padKeyLabel, type KeyMap } from './keymap'

// Roteiro para imprimir (funções puras, testadas em tests/printSheet.test.ts): o que vai na folha
// do mestre de cerimônias e do diretor, já em texto pronto.

/** Uma faixa do roteiro na folha. */
export interface PrintCue {
  /** "01", "02"... (a mesma numeração da tela). */
  number: string
  name: string
  /** Etiqueta: "Entrada", "Hino"... */
  tag: string
  /** Nota de deixa ('' = sem nota). */
  note: string
  hasAudio: boolean
  /** Duração do trecho que toca ("3:25"; "—" se desconhecida). */
  duration: string
  /** Como entra: "Sobrepor", "Abaixar as anteriores", "Transição cruzada (4 s)"... */
  enters: string
  /** Como sai: "Até o fim", "Saída gradual (3 s)", "Repetir (até abaixar)", "Repete o trecho até o TOCAR · depois saída gradual (2 s)", "Emendar na próxima (6 s)". */
  exits: string
  /** Só nas linhas de passo: o texto do passo ("Esperar 5 s depois que a de cima acabar"). Toma o lugar da etiqueta, da duração, da entrada e da saída. */
  step?: string
}

/** Um efeito da mesa na folha. */
export interface PrintPad {
  bank: PadBank
  /** Tecla de atalho de agora ("1"... "0", "Q", "W" no padrão); "—" = sem tecla. */
  key: string
  name: string
  /** "Sobrepor", "Recomeçar" ou "Liga-desliga". */
  mode: string
  loop: boolean
  hasAudio: boolean
  /** Duração do trecho com décimos ("0:02,5"; "—" se desconhecida). */
  duration: string
}

/** Uma lista na folha, com o nome dela de título. */
export interface PrintSection {
  title: string
  cues: PrintCue[]
}

export interface PrintSheet {
  eventName: string
  /** "3 de dezembro de 2026, 14:32". */
  printedAt: string
  /** "1 faixa", "12 faixas" (só as músicas; os passos não contam). */
  cueCount: string
  /** Soma dos trechos (a mesma conta do cabeçalho do roteiro). */
  totalDuration: string
  /** Todas as linhas, lista por lista, na ordem das abas. */
  cues: PrintCue[]
  /** Uma seção por lista, na ordem das abas; só com mais de uma lista (com uma, a folha não tem seção nem título). */
  sections?: PrintSection[]
  /** Efeitos por banco e tecla. */
  pads: PrintPad[]
}

/** Segundos curtos, à brasileira: "4 s", "1,5 s". */
export function seconds(value: number): string {
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`
}

/** Como a faixa entra: a transição sobre o que já toca e, se houver, a entrada gradual. */
export function cueEnters(cue: Pick<Cue, 'transition' | 'fadeIn' | 'crossfadeDuration'>): string {
  // Na transição cruzada, a entrada dura o mesmo que a saída das outras (a entrada gradual não vale).
  if (cue.transition === 'crossfade') return `Transição cruzada (${seconds(cue.crossfadeDuration)})`
  const base = cue.transition === 'fadeOutOthers' ? 'Abaixar as anteriores' : 'Sobrepor'
  return cue.fadeIn > 0 ? `${base} · Entrada gradual (${seconds(cue.fadeIn)})` : base
}

/**
 * Como a faixa sai: repetindo, só sai quando o operador abaixar; com a emenda, a próxima entra
 * sozinha; com o Fim do trecho antes do fim do arquivo, sai com a saída gradual; senão, toca até o fim.
 */
export function cueExits(
  cue: Cue,
  duration: number,
  sequence: SequenceSource,
  /** A linha logo abaixo é um passo: o passo decide o que vem, então não há emenda para contar. */
  beforeStep = false,
): string {
  if (cue.loop) return 'Repetir (até abaixar)'
  const follow = beforeStep ? { ...effectiveFollow(cue, sequence), autoFollow: false } : effectiveFollow(cue, sequence)
  if (cue.vamp) {
    // Repetindo, só sai no TOCAR; o que vem depois (a emenda ou a saída gradual) fica no roteiro, para o operador saber.
    const then = follow.autoFollow ? `emenda na próxima (${seconds(follow.autoFollowSeconds)})` : afterFade(cue, duration, 'saída gradual')
    return then ? `Repete o trecho até o TOCAR · depois ${then}` : 'Repete o trecho até o TOCAR'
  }
  if (follow.autoFollow) return `Emendar na próxima (${seconds(follow.autoFollowSeconds)})`
  const fade = afterFade(cue, duration, 'Saída gradual')
  return fade || 'Até o fim'
}

/** "<rótulo> (N s)" da saída gradual do fim do trecho; '' se não há. */
function afterFade(cue: Cue, duration: number, label: string): string {
  const fade = autoEndFade(playRegion(duration, cue.trimIn, cue.trimOut), cue.trimOut, duration, cue.fadeOut)
  return fade > 0 ? `${label} (${seconds(fade)})` : ''
}

/** Duração do trecho: "3:25" (ou "0:02,5" com décimos); desconhecida = "—". */
export function regionDuration(length: number, tenths = false): string {
  if (!Number.isFinite(length) || length <= 0) return '—'
  return tenths ? formatDuration(length, { tenths: true }).replace('.', ',') : formatDuration(length)
}

type Assets = Readonly<Record<string, AssetMeta>>

const durationOf = (assets: Assets, assetId: string | null): number => (assetId ? (assets[assetId]?.duration ?? 0) : 0)

/** Duração (s) do trecho que a faixa toca; infinita se não dá para saber. */
const cueLength = (cue: Cue, assets: Assets): number =>
  playRegion(cueMediaDuration(cue, assets), cue.trimIn, cue.trimOut).length

function printCue(cue: Cue, index: number, cues: readonly Cue[], assets: Assets, sequence: SequenceSource): PrintCue {
  if (isStep(cue)) {
    return {
      number: lineNumber(index),
      name: STEP_NAMES[cue.step.kind],
      tag: '',
      note: cue.note.trim(),
      hasAudio: true,
      duration: '',
      enters: '',
      exits: '',
      step: stepLineText(cue, cues, (id) => assets[id]?.name),
    }
  }
  const next = cues[index + 1]
  return {
    number: lineNumber(index),
    name: cue.name.trim() || 'Sem nome',
    tag: TAGS[cue.tag].label,
    note: cue.note.trim(),
    hasAudio: cue.assetId !== null || cue.video !== undefined,
    duration: regionDuration(cueLength(cue, assets)),
    enters: cueEnters(cue),
    exits: cueExits(cue, cueMediaDuration(cue, assets), sequence, next !== undefined && isStep(next)),
  }
}

function printPad(pad: Pad, assets: Assets, keymap: KeyMap): PrintPad {
  const { length } = playRegion(durationOf(assets, pad.assetId), pad.trimIn, pad.trimOut)
  return {
    bank: pad.bank,
    key: padKeyLabel(keymap, pad.slot) || '—',
    name: pad.name.trim() || 'Sem nome',
    mode: PAD_MODE_LABEL[pad.mode],
    loop: pad.loop,
    hasAudio: pad.assetId !== null,
    duration: regionDuration(length, true),
  }
}

/**
 * Monta a folha do evento aberto. `now` é o momento da impressão (data no cabeçalho); `keymap`, as teclas
 * do operador (a coluna Tecla dos efeitos mostra a tecla de agora).
 */
export function buildPrintSheet(project: Project, assets: Assets, now: Date, keymap: KeyMap = DEFAULT_KEYMAP): PrintSheet {
  const total = project.cues.reduce((sum, cue) => {
    const length = cueLength(cue, assets)
    return Number.isFinite(length) ? sum + length : sum
  }, 0)
  const songs = project.cues.filter((cue) => !isStep(cue)).length
  // Faixa de lista desconhecida vai para a primeira, como na tela.
  const groups = project.lists.length > 0 ? project.lists.map((list) => project.cues.filter((cue) => listOf(project, cue)?.id === list.id)) : [project.cues]
  const sections: PrintSection[] = groups.map((rows, i) => ({
    title: project.lists[i]?.name.trim() || 'Sem nome',
    cues: rows.map((cue, index) => printCue(cue, index, rows, assets, project.lists)),
  }))
  const pads = project.pads
    .slice()
    .sort((a, b) => a.bank.localeCompare(b.bank) || a.slot - b.slot)
    .map((pad) => printPad(pad, assets, keymap))
  const date = now.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' })
  const time = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return {
    eventName: project.name.trim() || 'Evento sem nome',
    printedAt: `${date}, ${time}`,
    cueCount: songs === 1 ? '1 faixa' : `${songs} faixas`,
    totalDuration: formatDuration(total),
    cues: sections.flatMap((section) => section.cues),
    ...(project.lists.length > 1 ? { sections } : {}),
    pads,
  }
}
