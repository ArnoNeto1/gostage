import type { EngineContextState } from '../audio/types'
import { effectiveFollow, type SequenceSource } from '../domain/sequence'
import type { Cue } from '../domain/types'
import { formatCopyTime, isStale, type BackupRecord, type FolderAccess } from '../backup/autoCopyRules'
import { formatDuration } from '../lib/time'
import { stepItems, type StepIssue } from './stepChecks'
import type { WakeLockStatus } from '../services/wakeLock'
import { PANIC_WITHOUT_KEY } from './keymapText'
import { screenMediaItems, type MissingScreenMedia } from './screenChecks'

// Checagem antes do evento (função pura, testada em tests/checklist.test.ts). A janela coleta a
// entrada e reavalia enquanto está aberta; aqui só se decide o que mostrar. Linguagem curta e
// prática, para quem está montando o som 30 minutos antes da formatura.

/** ✓ ok, ⚠ atenção, ✗ problema; 'info' só informa (não conta como ponto de atenção). */
export type CheckTone = 'ok' | 'warn' | 'bad' | 'info'

export type CheckId =
  | 'audio'
  | 'output'
  | 'preview'
  | 'script'
  | 'pads'
  | 'leveling'
  | 'smartFollow'
  | 'ecad'
  | `vamp-${string}`
  | `step-${string}`
  | `loop-${string}`
  | 'storage'
  | 'backup'
  | 'battery'
  | 'screen'
  | 'screenMedia'
  | 'screenMediaPhoto'
  | 'master'
  | 'shortcuts'

/** Ação rápida de um item (a janela sabe executar cada uma). */
export type CheckActionKind =
  | { kind: 'activateAudio' }
  | { kind: 'resumeAudio' }
  | { kind: 'openSettings' }
  | { kind: 'openCue'; cueId: string }
  | { kind: 'openPad'; padId: string }
  | { kind: 'backupNow' }
  | { kind: 'reauthorizeFolder' }
  | { kind: 'openEvents' }
  | { kind: 'keepScreenOn' }
  | { kind: 'requestStorage' }
  /** Abre a troca de teclas de atalho. */
  | { kind: 'openKeys' }

export interface CheckItem {
  id: CheckId
  tone: CheckTone
  title: string
  /** A frase principal. */
  text: string
  /** Explicação ou próximo passo, em letra menor. */
  detail?: string
  action?: { label: string; run: CheckActionKind }
}

export type PadReadiness = 'ready' | 'loading' | 'failed' | 'missing'

export interface ChecklistInput {
  now: number
  audio: { ready: boolean; contextState: EngineContextState }
  output: {
    supported: boolean
    /** Saída escolhida ('' = padrão do sistema). */
    deviceId: string
    /** A saída escolhida sumiu (o som foi para a padrão). */
    missing: boolean
    label: string | null
  }
  preview: {
    /** Fone escolhido ('' = mesmas caixas do evento). */
    deviceId: string
    /** O fone sumiu ou falhou: a prévia não toca. */
    missing: boolean
    /** O fone é a mesma saída do evento. */
    sharesEventOutput: boolean
    label: string | null
  }
  /** `hasAudio`: tem arquivo e o áudio (ou o vídeo) está carregado. `video`: linha de vídeo (o vídeo que falta vai no item do telão, não em "sem áudio"; sem medição de volume). `seconds`: duração do trecho que toca. `smartFollow`: a troca inteligente vale nesta faixa;
   * `smartPending`: ela vale e falta a análise das batidas desta faixa ou da próxima. `list`: o nome da lista, só com mais de uma lista no evento
   * (com `listId` e `listIndex`, a posição da aba: os avisos agrupam pelo id, na ordem das abas). */
  cues: readonly { id: string; name: string; hasAudio: boolean; seconds: number; measured: boolean; smartFollow: boolean; smartPending: boolean; video?: boolean; vamp?: boolean; noAuthors?: boolean; list?: string; listId?: string; listIndex?: number }[]
  pads: readonly { id: string; name: string; state: PadReadiness }[]
  levelMusic: boolean
  storage: {
    /** App de Windows: os dados ficam na pasta do app. */
    desktop: boolean
    /** Armazenamento persistente (`null` = o navegador não informa). */
    persisted: boolean | null
    /** Espaço livre estimado (bytes; `null` = desconhecido). */
    freeBytes: number | null
  }
  backup: { last: BackupRecord | null; updatedAt: number; access: FolderAccess; copying: boolean }
  /** `null` = o navegador não informa a bateria: o item some. */
  battery: { charging: boolean; level: number } | null
  wake: WakeLockStatus
  masterVolume: number
  /** Passos do roteiro com problema (`findStepIssues`); `cues` traz só as músicas. */
  steps: readonly StepIssue[]
  /** Listas com "Recomeçar" ligado e sequência desligada. */
  idleLoops?: readonly { id: string; name: string }[]
  /** O nome da tecla do Parar tudo; `null` = sem tecla (aviso: é o botão de emergência). */
  panicKey: string | null
  /** Vídeos e fotos do telão que faltam (`findMissingScreenMedia`). */
  screen?: MissingScreenMedia
}

/** Abaixo disto de espaço livre estimado, avisa. */
export const LOW_SPACE_BYTES = 1024 ** 3

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const shorten = (name: string): string => {
  const chars = Array.from(name.trim() || 'sem nome')
  return chars.length > 40 ? `${chars.slice(0, 39).join('')}…` : chars.join('')
}

/** '"A"', '"A" e "B"', '"A", "B" e "C"', '"A", "B", "C" e mais 2'. */
export function listNames(names: readonly string[], max = 3): string {
  const quoted = names.map((name) => `"${shorten(name)}"`)
  if (quoted.length > max) return `${quoted.slice(0, max).join(', ')} e mais ${quoted.length - max}`
  if (quoted.length <= 1) return quoted[0] ?? ''
  return `${quoted.slice(0, -1).join(', ')} e ${quoted[quoted.length - 1]}`
}

const formatBytes = (bytes: number): string =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`
    : `${Math.max(0, Math.round(bytes / 1024 ** 2))} MB`

const SETTINGS = { label: 'Abrir os ajustes', run: { kind: 'openSettings' } } as const

function audioItem({ audio }: ChecklistInput): CheckItem {
  const base = { id: 'audio', title: 'Áudio' } as const
  if (!audio.ready) {
    return {
      ...base,
      tone: 'bad',
      text: 'O áudio não está ativado: nada toca até você ativar.',
      action: { label: 'Ativar o áudio', run: { kind: 'activateAudio' } },
    }
  }
  if (audio.contextState !== 'running') {
    return {
      ...base,
      tone: 'bad',
      text: 'O áudio foi pausado pelo sistema: retome antes de tocar.',
      action: { label: 'Retomar o áudio', run: { kind: 'resumeAudio' } },
    }
  }
  return { ...base, tone: 'ok', text: 'Ativado e pronto para tocar.' }
}

function outputItem({ output }: ChecklistInput): CheckItem {
  const base = { id: 'output', title: 'Saída do evento' } as const
  if (!output.supported) {
    return {
      ...base,
      tone: 'warn',
      text: 'O som sai na saída padrão do sistema. Confira se é a mesa de som.',
      detail: 'Este navegador não deixa escolher a saída: use o Chrome ou o Edge.',
    }
  }
  if (output.deviceId !== '' && output.missing) {
    return {
      ...base,
      tone: 'bad',
      text: 'A saída escolhida sumiu: o som foi para a saída padrão do sistema.',
      detail: 'Confira o cabo ou a interface de áudio, ou escolha outra saída.',
      action: SETTINGS,
    }
  }
  if (output.deviceId === '') {
    return { ...base, tone: 'warn', text: 'O som sai na saída padrão do sistema. Confira se é a mesa de som.', action: SETTINGS }
  }
  return { ...base, tone: 'ok', text: output.label ? `O som sai em "${output.label}".` : 'O som sai na saída escolhida.' }
}

function previewItem({ preview }: ChecklistInput): CheckItem {
  const base = { id: 'preview', title: 'Fone da prévia' } as const
  if (preview.deviceId === '') {
    return {
      ...base,
      tone: 'warn',
      text: 'Sem fone: a prévia sai nas caixas do evento.',
      detail: 'Escolha um fone nos ajustes para conferir as faixas sem o público ouvir.',
      action: SETTINGS,
    }
  }
  if (preview.sharesEventOutput) {
    return { ...base, tone: 'bad', text: 'O fone da prévia é a mesma saída do evento: o público ouviria a prévia.', action: SETTINGS }
  }
  if (preview.missing) {
    return { ...base, tone: 'warn', text: 'O fone da prévia sumiu: a prévia não toca até ele voltar.', action: SETTINGS }
  }
  return { ...base, tone: 'ok', text: preview.label ? `A prévia sai no fone "${preview.label}".` : 'A prévia sai no fone escolhido.' }
}

function scriptItem({ cues }: ChecklistInput): CheckItem {
  const base = { id: 'script', title: 'Roteiro' } as const
  if (cues.length === 0) return { ...base, tone: 'bad', text: 'O roteiro está vazio.' }
  const total = cues.reduce((sum, cue) => sum + (Number.isFinite(cue.seconds) && cue.seconds > 0 ? cue.seconds : 0), 0)
  const summary = `${count(cues.length, 'faixa', 'faixas')}, ${formatDuration(total)} no total.`
  const missing = cues.filter((cue) => !cue.hasAudio && !cue.video)
  if (missing.length > 0) {
    // Uma frase por lista (com mais de uma), pelo id (nomes iguais ficam separados) e na ordem das abas.
    const keyOf = (cue: (typeof missing)[number]): string | undefined => cue.listId ?? cue.list
    const groups = [...new Set(missing.map(keyOf))]
      .map((key) => missing.filter((cue) => keyOf(cue) === key))
      .sort((a, b) => (a[0].listIndex ?? 0) - (b[0].listIndex ?? 0))
    const text = groups
      .map((rows) => {
        const list = rows[0].list
        return `${list === undefined ? '' : `${list}: `}${count(rows.length, 'faixa', 'faixas')} sem áudio: ${listNames(rows.map((cue) => cue.name))}.`
      })
      .join(' ')
    return {
      ...base,
      tone: 'bad',
      text,
      detail: `${summary} Abra a faixa e escolha o arquivo de novo.`,
      action: { label: 'Abrir a faixa', run: { kind: 'openCue', cueId: missing[0].id } },
    }
  }
  return { ...base, tone: 'ok', text: summary }
}

function padsItem({ pads, audio }: ChecklistInput): CheckItem {
  const base = { id: 'pads', title: 'Efeitos' } as const
  if (pads.length === 0) return { ...base, tone: 'ok', text: 'Nenhum efeito na mesa.' }
  const broken = pads.filter((pad) => pad.state === 'failed' || pad.state === 'missing')
  if (broken.length > 0) {
    return {
      ...base,
      tone: 'bad',
      text: `${count(broken.length, 'efeito não vai', 'efeitos não vão')} tocar: ${listNames(broken.map((pad) => pad.name))}.`,
      detail: 'O áudio está faltando ou não pôde ser lido. Abra o efeito e escolha o arquivo de novo.',
      action: { label: 'Abrir o efeito', run: { kind: 'openPad', padId: broken[0].id } },
    }
  }
  const loading = pads.filter((pad) => pad.state === 'loading').length
  if (loading > 0) {
    return {
      ...base,
      tone: 'warn',
      text: audio.ready ? `${count(loading, 'efeito ainda carregando', 'efeitos ainda carregando')}.` : 'Os efeitos carregam quando o áudio for ativado.',
    }
  }
  return { ...base, tone: 'ok', text: pads.length === 1 ? 'O efeito está pronto.' : `Os ${pads.length} efeitos estão prontos.` }
}

function levelingItem({ levelMusic, cues }: ChecklistInput): CheckItem {
  const base = { id: 'leveling', title: 'Nivelar o volume' } as const
  if (!levelMusic) return { ...base, tone: 'info', text: 'Desligado: cada faixa toca com o volume do arquivo.' }
  const waiting = cues.filter((cue) => cue.hasAudio && !cue.video && !cue.measured).length
  if (waiting > 0) {
    return {
      ...base,
      tone: 'warn',
      text: `${count(waiting, 'faixa toca', 'faixas tocam')} sem ajuste até a medição terminar.`,
      detail: 'A medição corre sozinha com tudo em silêncio.',
    }
  }
  return { ...base, tone: 'ok', text: 'Todas as faixas estão medidas e niveladas.' }
}

/** A troca inteligente vale nesta faixa: pela emenda efetiva (a dela ou a do roteiro) e sem "Repetir". */
export function smartFollowApplies(cue: Cue, sequence: SequenceSource): boolean {
  const follow = effectiveFollow(cue, sequence)
  return follow.autoFollow && follow.smartFollow && !cue.loop
}

function smartFollowItem({ cues, storage }: ChecklistInput): CheckItem | null {
  const smart = cues.filter((cue) => cue.smartFollow)
  if (smart.length === 0) return null
  const base = { id: 'smartFollow', title: 'Troca inteligente' } as const
  if (!storage.desktop) {
    return { ...base, tone: 'info', text: 'Disponível no app de Windows: aqui as faixas usam a emenda comum.' }
  }
  const pending = smart.filter((cue) => cue.smartPending)
  if (pending.length > 0) {
    const one = pending.length === 1
    return {
      ...base,
      tone: 'warn',
      text: `${one ? '1 troca inteligente ainda sem análise' : `${pending.length} trocas inteligentes ainda sem análise`}: ${listNames(pending.map((cue) => cue.name))}. Até lá, ${one ? 'usa' : 'usam'} a emenda comum.`,
      detail: 'A análise corre sozinha com tudo em silêncio.',
    }
  }
  return {
    ...base,
    tone: 'ok',
    text: smart.length === 1 ? 'A troca inteligente está pronta.' : `As ${smart.length} trocas inteligentes estão prontas.`,
  }
}

/** Uma faixa com trecho repetido: informa que o TOCAR seguinte sai da repetição (não é problema). */
function vampItems({ cues }: ChecklistInput): CheckItem[] {
  return cues
    .filter((cue) => cue.vamp === true)
    .map((cue) => ({
      id: `vamp-${cue.id}` as const,
      tone: 'info' as const,
      title: 'Repetir trecho',
      text: `«${shorten(cue.name)}» repete um trecho: o TOCAR seguinte sai da repetição.`,
    }))
}

/** "Recomeçar do início" numa lista sem sequência: só informa. */
function idleLoopItems({ idleLoops = [] }: ChecklistInput): CheckItem[] {
  return idleLoops.map((list) => ({
    id: `loop-${list.id}` as const,
    tone: 'info' as const,
    title: 'Recomeçar do início',
    text: `«${shorten(list.name)}» tem "Recomeçar do início" ligado, mas a sequência está desligada: a chave não faz nada.`,
  }))
}

/** Faixas com áudio sem autor: o relatório do ECAD sairia com a coluna em branco (só informa). */
function ecadItem({ cues }: ChecklistInput): CheckItem | null {
  const n = cues.filter((cue) => cue.noAuthors === true).length
  if (n === 0) return null
  return {
    id: 'ecad',
    tone: 'info',
    title: 'Relatório do ECAD',
    text: `${count(n, 'música', 'músicas')} do roteiro sem autor (para o relatório do ECAD)`,
  }
}

function storageItem({ storage }: ChecklistInput): CheckItem {
  const base = { id: 'storage', title: 'Armazenamento' } as const
  const lowSpace = storage.freeBytes !== null && storage.freeBytes < LOW_SPACE_BYTES
  const space = lowSpace && storage.freeBytes !== null ? `Pouco espaço livre no disco: cerca de ${formatBytes(storage.freeBytes)}.` : ''
  if (!storage.desktop && storage.persisted !== true) {
    return {
      ...base,
      tone: 'warn',
      text: 'O navegador pode apagar os áudios do evento se o disco encher (armazenamento não garantido).',
      detail: `${space ? `${space} ` : ''}Instalar o GoStage como app (ícone na barra de endereço) ajuda o navegador a guardar de vez.`,
      action: { label: 'Pedir de novo', run: { kind: 'requestStorage' } },
    }
  }
  if (lowSpace) {
    return { ...base, tone: 'warn', text: space, detail: 'Importar mais áudios pode falhar. Libere espaço antes do evento.' }
  }
  return storage.desktop
    ? { ...base, tone: 'ok', text: 'Os dados ficam na pasta do app de Windows.' }
    : { ...base, tone: 'ok', text: 'Armazenamento garantido: o navegador não apaga os dados do evento.' }
}

function backupItem({ backup, now }: ChecklistInput): CheckItem {
  const base = { id: 'backup', title: 'Cópia de segurança' } as const
  const stale = isStale(backup.last, backup.updatedAt)
  if (backup.copying && stale) return { ...base, tone: 'warn', text: 'Fazendo a cópia agora…' }
  const action: CheckItem['action'] =
    backup.access === 'granted'
      ? { label: 'Fazer cópia agora', run: { kind: 'backupNow' } }
      : backup.access === 'prompt'
        ? { label: 'Reautorizar a pasta', run: { kind: 'reauthorizeFolder' } }
        : { label: 'Exportar', run: { kind: 'openEvents' } }
  if (!backup.last) {
    return {
      ...base,
      tone: 'bad',
      text: 'Este evento ainda não tem cópia de segurança.',
      detail: 'Se o computador falhar, o roteiro e os áudios se perdem.',
      action,
    }
  }
  const when = formatCopyTime(backup.last.at, now)
  if (backup.last.projectUpdatedAt < backup.updatedAt) {
    return { ...base, tone: 'warn', text: `Houve mudanças depois da última cópia (${when}).`, action }
  }
  // Download comum: nada confirma que o arquivo foi salvo (o download pode ter sido cancelado ou bloqueado).
  if (backup.last.kind === 'download') {
    return {
      ...base,
      tone: 'warn',
      text: `Exportada por download ${when}; confira se o arquivo está na pasta Downloads.`,
      action,
    }
  }
  return { ...base, tone: 'ok', text: `Cópia em dia: ${backup.last.kind === 'manual' ? 'exportada' : 'na pasta'} ${when}.` }
}

function batteryItem({ battery }: ChecklistInput): CheckItem | null {
  if (!battery) return null
  const base = { id: 'battery', title: 'Bateria' } as const
  const level = Number.isFinite(battery.level) ? Math.round(Math.min(1, Math.max(0, battery.level)) * 100) : null
  if (!battery.charging) {
    return {
      ...base,
      tone: 'warn',
      text: level === null ? 'Fora da tomada: o notebook está na bateria.' : `Fora da tomada: bateria em ${level}%.`,
      detail: 'Ligue o carregador antes de começar.',
    }
  }
  return { ...base, tone: 'ok', text: level === null ? 'Na tomada.' : `Na tomada (bateria em ${level}%).` }
}

function screenItem({ wake }: ChecklistInput): CheckItem {
  const base = { id: 'screen', title: 'Tela' } as const
  if (wake === 'active') return { ...base, tone: 'ok', text: 'A tela fica acesa durante o evento.' }
  if (wake === 'unsupported') {
    return {
      ...base,
      tone: 'warn',
      text: 'A tela pode apagar durante o evento.',
      detail: 'Este navegador não segura a tela acesa: desligue a proteção de tela e a economia de energia do notebook.',
    }
  }
  return {
    ...base,
    tone: 'warn',
    text: 'A tela pode apagar durante o evento.',
    detail: 'Desligue também a economia de energia do notebook.',
    action: { label: 'Manter a tela acesa', run: { kind: 'keepScreenOn' } },
  }
}

function masterItem({ masterVolume }: ChecklistInput): CheckItem {
  const base = { id: 'master', title: 'Volume Geral' } as const
  if (!(masterVolume > 0)) {
    return { ...base, tone: 'bad', text: 'O volume Geral está no zero: nada sai nas caixas.', detail: 'Suba o Geral, no alto da tela.' }
  }
  const db = 20 * Math.log10(masterVolume)
  const text = db.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return { ...base, tone: 'ok', text: `Volume Geral em ${text} dB.` }
}

/** O Parar tudo sem tecla: o item só aparece com o problema. */
function shortcutsItem({ panicKey }: ChecklistInput): CheckItem | null {
  if (panicKey !== null) return null
  return {
    id: 'shortcuts',
    tone: 'warn',
    title: 'Atalhos',
    text: PANIC_WITHOUT_KEY,
    action: { label: 'Trocar teclas', run: { kind: 'openKeys' } },
  }
}

/** Os itens da checagem, na ordem em que o operador confere. A bateria some se o navegador não informa. */
export function buildChecklist(input: ChecklistInput): CheckItem[] {
  const items: (CheckItem | null)[] = [
    audioItem(input),
    outputItem(input),
    previewItem(input),
    scriptItem(input),
    padsItem(input),
    levelingItem(input),
    smartFollowItem(input),
    ...vampItems(input),
    ...stepItems(input.steps),
    ...idleLoopItems(input),
    ...screenMediaItems(input.screen),
    ecadItem(input),
    storageItem(input),
    backupItem(input),
    batteryItem(input),
    screenItem(input),
    masterItem(input),
    shortcutsItem(input),
  ]
  return items.filter((item): item is CheckItem => item !== null)
}

/** Rodapé: "Tudo pronto" ou "N pontos de atenção" (atenção e problema contam; o informativo, não). */
export function checklistSummary(items: readonly CheckItem[]): { attention: number; text: string } {
  const attention = items.filter((item) => item.tone === 'warn' || item.tone === 'bad').length
  return { attention, text: attention === 0 ? 'Tudo pronto' : `${count(attention, 'ponto', 'pontos')} de atenção` }
}
