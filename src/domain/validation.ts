import { DEFAULT_ECAD, DEFAULT_SETTINGS, PADS_PER_BANK, PAD_COLOR_IDS, SCHEMA_VERSION, TAG_IDS, createCue, createPad } from './defaults'
import { DEFAULT_LIST_ID, assignCuesToLists, sanitizeLists, sequenceOf } from './lists'
import { normalizeVideoCue, sanitizeCueScreenFields, sanitizePhotoId } from './screen'
import { normalizeStep, sanitizeStep } from './steps'
import type {
  AssetLoudness,
  Cue,
  DuckMode,
  EcadSettings,
  EqBands,
  LowerMode,
  Pad,
  PadBank,
  PadMode,
  Project,
  ProjectSettings,
  TransitionMode,
} from './types'

// ---------------------------------------------------------------------------
// Arquivos de áudio
// ---------------------------------------------------------------------------

export const ACCEPTED_EXTENSIONS: readonly string[] = [
  '.mp3', '.wav', '.ogg', '.oga', '.m4a', '.aac', '.flac', '.opus', '.webm',
]
/** Vídeos aceitos: só o som deles entra, extraído na importação (services/videoAudio.ts). O .mov é tentativa. */
export const VIDEO_EXTENSIONS: readonly string[] = ['.mp4', '.m4v', '.mov']
const VIDEO_MIME_TYPES: readonly string[] = ['video/mp4', 'video/x-m4v', 'video/quicktime']
/** Valor pronto para `<input type="file" accept>` (áudios e os vídeos aceitos, sem abrir para todo vídeo). */
export const AUDIO_ACCEPT_ATTR = ['audio/*', ...ACCEPTED_EXTENSIONS, ...VIDEO_EXTENSIONS].join(',')
/** Limite de sanidade por arquivo (1 GB). */
export const MAX_AUDIO_FILE_BYTES = 1024 * 1024 * 1024

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * Vídeo do qual só o som entra (MP4, M4V, MOV), pela extensão ou, sem uma extensão conhecida, pelo
 * MIME. Extensão de áudio (.m4a...) é áudio mesmo se o sistema disser "video/mp4".
 */
export function isVideoFile(file: { name: string; type: string }): boolean {
  const extension = fileExtension(file.name)
  if (VIDEO_EXTENSIONS.includes(extension)) return true
  return !ACCEPTED_EXTENSIONS.includes(extension) && VIDEO_MIME_TYPES.includes(file.type)
}

/** Pode ser importado: áudio (pela extensão ou MIME audio/*) ou um dos vídeos aceitos. */
export function isAcceptedAudioFile(file: { name: string; type: string }): boolean {
  if (ACCEPTED_EXTENSIONS.includes(fileExtension(file.name))) return true
  return isVideoFile(file) || file.type.startsWith('audio/')
}

export function guessAudioMime(name: string): string {
  return MIME_BY_EXT[fileExtension(name)] ?? 'application/octet-stream'
}

// ---------------------------------------------------------------------------
// Limites e normalização
// ---------------------------------------------------------------------------

type Range = readonly [min: number, max: number]

export const LIMITS = {
  cueVolume: [0, 1.5],
  fadeIn: [0, 5],
  fadeOut: [0.5, 8],
  crossfade: [0.5, 10],
  autoFollow: [1, 12],
  padVolume: [0, 1.5],
  padFade: [0, 8],
  masterVolume: [0, 1],
  duckLevel: [0, 1],
  duckTime: [0.05, 5],
  fadeAll: [0.5, 15],
  manualFadeOut: [0.5, 15],
  /** Volume do fundo do botão Abaixar (ganho linear). */
  lowerLevel: [0.05, 0.5],
  loopCrossfade: [0, 5],
  /** Loudness medida (LUFS): abaixo de −70 nada passa do gate; acima de +20 é dado estranho. */
  loudness: [-70, 20],
  /** Pico de amostra medido (dBFS); arquivos em ponto flutuante podem passar de 0. */
  peak: [-120, 40],
  /** Ganho de cada faixa do equalizador (dB). */
  eqGain: [-12, 12],
} as const satisfies Record<string, Range>

/** Passo do equalizador (dB): o mesmo dos controles. */
export const EQ_STEP = 0.5

/** Menor região tocável entre Trim In e Trim Out (s). */
export const MIN_REGION = 0.1

/** Menor trecho que o Repetir trecho aceita (s): menos que isso vira estalo, não repetição. */
export const MIN_VAMP = 1

export const TRANSITIONS: readonly TransitionMode[] = ['overlap', 'fadeOutOthers', 'crossfade']
export const PAD_MODES: readonly PadMode[] = ['overlap', 'retrigger', 'toggle']
export const DUCK_MODES: readonly DuckMode[] = ['toggle', 'push']
export const LOWER_MODES: readonly LowerMode[] = ['fundo', 'mudo', 'pausa']
const BANKS: readonly PadBank[] = ['A', 'B']

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

const clampTo = (value: number, [min, max]: Range): number => clamp(value, min, max)

/** Folga na conta do trecho mínimo: décimos não são exatos em ponto flutuante (0,2 + 0,1 > 0,3). */
const TRIM_EPSILON = 1e-6

/** Corte (faixas e efeitos): Começo ≥ 0; Fim inválido (antes de Começo + trecho mínimo) vira `null` (até o fim). */
function normalizeTrim(trimIn: number, trimOut: number | null): { trimIn: number; trimOut: number | null } {
  const start = Math.max(0, Number.isFinite(trimIn) ? trimIn : 0)
  const end =
    trimOut !== null && Number.isFinite(trimOut) && trimOut >= start + MIN_REGION - TRIM_EPSILON ? trimOut : null
  return { trimIn: start, trimOut: end }
}

/**
 * Ganho de uma faixa do equalizador: no passo de 0,5 dB e dentro de ±12 dB. O que não for número
 * finito vira 0 dB (o som como está), nunca um extremo.
 */
function eqGain(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  // `|| 0`: −0 vira 0 (senão apareceria "−0 dB" e contaria como mudança).
  return Math.round(clampTo(value, LIMITS.eqGain) / EQ_STEP) * EQ_STEP || 0
}

/** Equalizador nos limites e no passo. Se já estava certo, volta o mesmo objeto. */
export function normalizeEq(eq: EqBands): EqBands {
  const source: Partial<EqBands> = eq ?? {}
  const low = eqGain(source.low)
  const mid = eqGain(source.mid)
  const high = eqGain(source.high)
  return Object.is(low, source.low) && Object.is(mid, source.mid) && Object.is(high, source.high)
    ? eq
    : { low, mid, high }
}

/** Equalizador zerado (o som como está)? */
export const isFlatEq = (eq: EqBands): boolean => eq.low === 0 && eq.mid === 0 && eq.high === 0

/** Os mesmos ganhos nas três faixas? */
export const sameEq = (a: EqBands, b: EqBands): boolean => a.low === b.low && a.mid === b.mid && a.high === b.high

/** Contexto opcional de `normalizeCue`: o que só quem edita sabe. */
export interface NormalizeCueOptions {
  /** Duração do arquivo (s), quando conhecida: limita o fim do trecho se a faixa não tem Fim. */
  duration?: number
  /** O que o pedido de edição trouxe. Se `vamp` e `loop` ficariam ligados juntos, vale o que chegou agora. */
  patch?: Partial<Cue>
}

/**
 * Repetir trecho: marcadores presos à região [trimIn, trimOut ?? duração] e trecho de pelo menos
 * `MIN_VAMP`; senão desliga. Não convive com `loop`: o que está no pedido vence; sem pedido, o `vamp`.
 */
function normalizeVamp(
  cue: Cue,
  trim: { trimIn: number; trimOut: number | null },
  { duration, patch }: NormalizeCueOptions,
): Pick<Cue, 'vamp' | 'vampStart' | 'vampEnd' | 'loop'> {
  const finite = (n: number): number => (Number.isFinite(n) ? n : 0)
  const loopWins = patch?.loop === true && patch.vamp !== true
  let vamp = cue.vamp === true && !loopWins
  const known = duration !== undefined && Number.isFinite(duration) && duration > 0
  const end = trim.trimOut ?? (known ? duration : Infinity)
  let vampStart = finite(cue.vampStart)
  let vampEnd = finite(cue.vampEnd)
  if (vamp) {
    vampStart = clamp(vampStart, trim.trimIn, end)
    vampEnd = clamp(vampEnd, trim.trimIn, end)
    if (vampEnd - vampStart < MIN_VAMP - TRIM_EPSILON) vamp = false
  }
  return { vamp, vampStart, vampEnd, loop: vamp ? false : cue.loop === true }
}

/** Tamanho máximo do título e dos autores da música. */
export const SONG_TEXT_MAX = 200

const STEP_CUE_FIELDS = {
  assetId: null,
  loop: false,
  vamp: false,
  autoFollow: false,
  smartFollow: false,
} as const

export function normalizeCue(cue: Cue, options: NormalizeCueOptions = {}): Cue {
  // Passo: linha sem áudio nem emenda (steps.ts). `step` ausente = música, sem a chave.
  if (cue.step) {
    return {
      ...cue,
      ...STEP_CUE_FIELDS,
      step: normalizeStep(cue.step),
      name: cue.name.slice(0, 200),
      note: cue.note.slice(0, 2000),
      songTitle: cue.songTitle.slice(0, SONG_TEXT_MAX),
      songAuthors: cue.songAuthors.slice(0, SONG_TEXT_MAX),
    }
  }
  const trim = normalizeTrim(cue.trimIn, cue.trimOut)
  return normalizeVideoCue({
    ...cue,
    name: cue.name.slice(0, 200),
    note: cue.note.slice(0, 2000),
    songTitle: cue.songTitle.slice(0, SONG_TEXT_MAX),
    songAuthors: cue.songAuthors.slice(0, SONG_TEXT_MAX),
    volume: clampTo(cue.volume, LIMITS.cueVolume),
    ...trim,
    ...normalizeVamp(cue, trim, options),
    fadeIn: clampTo(cue.fadeIn, LIMITS.fadeIn),
    fadeOut: clampTo(cue.fadeOut, LIMITS.fadeOut),
    crossfadeDuration: clampTo(cue.crossfadeDuration, LIMITS.crossfade),
    autoFollow: cue.autoFollow === true,
    autoFollowSeconds: clampTo(cue.autoFollowSeconds, LIMITS.autoFollow),
    smartFollow: cue.smartFollow === true,
    eq: normalizeEq(cue.eq),
  })
}

export function normalizePad(pad: Pad): Pad {
  return {
    ...pad,
    name: pad.name.slice(0, 60),
    songTitle: pad.songTitle.slice(0, SONG_TEXT_MAX),
    songAuthors: pad.songAuthors.slice(0, SONG_TEXT_MAX),
    slot: Math.round(clamp(pad.slot, 0, PADS_PER_BANK - 1)),
    volume: clampTo(pad.volume, LIMITS.padVolume),
    fadeIn: clampTo(pad.fadeIn, LIMITS.padFade),
    fadeOut: clampTo(pad.fadeOut, LIMITS.padFade),
    ...normalizeTrim(pad.trimIn, pad.trimOut),
  }
}

export function normalizeSettings(s: ProjectSettings): ProjectSettings {
  return {
    ...s,
    masterVolume: clampTo(s.masterVolume, LIMITS.masterVolume),
    duckLevel: clampTo(s.duckLevel, LIMITS.duckLevel),
    duckAttack: clampTo(s.duckAttack, LIMITS.duckTime),
    duckRelease: clampTo(s.duckRelease, LIMITS.duckTime),
    fadeAllDuration: clampTo(s.fadeAllDuration, LIMITS.fadeAll),
    manualFadeOut: clampTo(s.manualFadeOut, LIMITS.manualFadeOut),
    loopCrossfade: clampTo(s.loopCrossfade, LIMITS.loopCrossfade),
    // Só um `true` explícito liga: nada de nivelar (mudar volumes do show) sem o operador pedir.
    levelMusic: s.levelMusic === true,
    masterEq: normalizeEq(s.masterEq),
    sequenceFollow: s.sequenceFollow === true,
    sequenceFollowSeconds: clampTo(s.sequenceFollowSeconds, LIMITS.autoFollow),
    // Só um `false` explícito desliga: o padrão do roteiro é a troca inteligente ligada.
    sequenceSmartFollow: s.sequenceSmartFollow !== false,
    lowerMode: LOWER_MODES.includes(s.lowerMode) ? s.lowerMode : DEFAULT_SETTINGS.lowerMode,
    lowerLevel: clampTo(s.lowerLevel, LIMITS.lowerLevel),
  }
}

// ---------------------------------------------------------------------------
// Sanitização de dados externos (IndexedDB, cópias .gostage.zip e .stagecue.zip)
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function readStr(o: Obj, key: string, fallback: string, max: number): string {
  const v = o[key]
  return typeof v === 'string' ? v.slice(0, max) : fallback
}

function readNum(o: Obj, key: string, fallback: number): number {
  const v = o[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** Número finito, ou `null` (ex.: Fim do trecho "até o fim"). */
function readNumOrNull(o: Obj, key: string): number | null {
  const v = o[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function readBool(o: Obj, key: string, fallback: boolean): boolean {
  const v = o[key]
  return typeof v === 'boolean' ? v : fallback
}

function readOneOf<T extends string>(o: Obj, key: string, allowed: readonly T[], fallback: T): T {
  const v = o[key]
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

/**
 * Equalizador vindo de fora (banco, cópia de segurança): só as três faixas. Evento de versão
 * anterior (sem o campo) ou valor estranho = 0 dB: o som continua como estava.
 */
export function sanitizeEq(raw: unknown): EqBands {
  const o = isObj(raw) ? raw : {}
  return { low: eqGain(o.low), mid: eqGain(o.mid), high: eqGain(o.high) }
}

export function sanitizeCue(raw: unknown): Cue | null {
  if (!isObj(raw)) return null
  const base = createCue()
  const step = sanitizeStep(raw.step)
  return normalizeCue({
    id: readStr(raw, 'id', '', 100) || base.id,
    assetId: typeof raw.assetId === 'string' ? raw.assetId : null,
    name: readStr(raw, 'name', '', 200).trim() || 'Sem nome',
    note: readStr(raw, 'note', '', 2000),
    // Evento de versão anterior (sem os campos) = sem título nem autores.
    songTitle: readStr(raw, 'songTitle', '', SONG_TEXT_MAX),
    songAuthors: readStr(raw, 'songAuthors', '', SONG_TEXT_MAX),
    tag: readOneOf(raw, 'tag', TAG_IDS, 'outro'),
    volume: readNum(raw, 'volume', base.volume),
    trimIn: readNum(raw, 'trimIn', 0),
    trimOut: readNumOrNull(raw, 'trimOut'),
    fadeIn: readNum(raw, 'fadeIn', base.fadeIn),
    fadeOut: readNum(raw, 'fadeOut', base.fadeOut),
    loop: readBool(raw, 'loop', false),
    vamp: readBool(raw, 'vamp', false),
    vampStart: readNum(raw, 'vampStart', 0),
    vampEnd: readNum(raw, 'vampEnd', 0),
    transition: readOneOf(raw, 'transition', TRANSITIONS, 'overlap'),
    crossfadeDuration: readNum(raw, 'crossfadeDuration', base.crossfadeDuration),
    autoFollow: readBool(raw, 'autoFollow', false),
    autoFollowSeconds: readNum(raw, 'autoFollowSeconds', base.autoFollowSeconds),
    smartFollow: readBool(raw, 'smartFollow', false),
    eq: sanitizeEq(raw.eq),
    // Evento de versão anterior (sem o campo) = a primeira lista; lista desconhecida vai para ela (sanitizeProject).
    listId: readStr(raw, 'listId', '', 100) || DEFAULT_LIST_ID,
    ...(step ? { step } : {}),
    ...sanitizeCueScreenFields(raw, step !== undefined),
  })
}

export function sanitizePad(raw: unknown): Pad | null {
  if (!isObj(raw)) return null
  const slot = raw.slot
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= PADS_PER_BANK) return null
  const bank = readOneOf(raw, 'bank', BANKS, 'A')
  const base = createPad(bank, slot)
  return normalizePad({
    ...base,
    id: readStr(raw, 'id', '', 100) || base.id,
    assetId: typeof raw.assetId === 'string' ? raw.assetId : null,
    name: readStr(raw, 'name', '', 60).trim() || base.name,
    // Evento de versão anterior (sem os campos) = sem título nem autores, fora do relatório do ECAD.
    songTitle: readStr(raw, 'songTitle', '', SONG_TEXT_MAX),
    songAuthors: readStr(raw, 'songAuthors', '', SONG_TEXT_MAX),
    ecad: readBool(raw, 'ecad', false),
    color: readOneOf(raw, 'color', PAD_COLOR_IDS, base.color),
    volume: readNum(raw, 'volume', base.volume),
    mode: readOneOf(raw, 'mode', PAD_MODES, base.mode),
    loop: readBool(raw, 'loop', false),
    fadeIn: readNum(raw, 'fadeIn', base.fadeIn),
    fadeOut: readNum(raw, 'fadeOut', base.fadeOut),
    // Evento antigo (sem os campos) = efeito sem corte.
    trimIn: readNum(raw, 'trimIn', 0),
    trimOut: readNumOrNull(raw, 'trimOut'),
  })
}

export function sanitizeSettings(raw: unknown): ProjectSettings {
  const o = isObj(raw) ? raw : {}
  const d = DEFAULT_SETTINGS
  return normalizeSettings({
    masterVolume: readNum(o, 'masterVolume', d.masterVolume),
    duckLevel: readNum(o, 'duckLevel', d.duckLevel),
    duckAttack: readNum(o, 'duckAttack', d.duckAttack),
    duckRelease: readNum(o, 'duckRelease', d.duckRelease),
    duckMode: readOneOf(o, 'duckMode', DUCK_MODES, d.duckMode),
    fadeAllDuration: readNum(o, 'fadeAllDuration', d.fadeAllDuration),
    manualFadeOut: readNum(o, 'manualFadeOut', d.manualFadeOut),
    loopCrossfade: readNum(o, 'loopCrossfade', d.loopCrossfade),
    // Evento da 0.2.0 (sem o campo) ou valor estranho: desligado. Ligar mudaria até ±12 dB o volume
    // das músicas (os efeitos não), e o equilíbrio acertado no ensaio mudaria sem o operador mexer.
    // Só evento novo (createProject) nasce ligado.
    levelMusic: readBool(o, 'levelMusic', false),
    masterEq: sanitizeEq(o.masterEq),
    sequenceFollow: readBool(o, 'sequenceFollow', d.sequenceFollow),
    sequenceFollowSeconds: readNum(o, 'sequenceFollowSeconds', d.sequenceFollowSeconds),
    sequenceSmartFollow: readBool(o, 'sequenceSmartFollow', d.sequenceSmartFollow),
    // Evento de versão anterior (sem os campos): o botão Abaixar deixa no fundo baixo, a 20%.
    lowerMode: readOneOf(o, 'lowerMode', LOWER_MODES, d.lowerMode),
    lowerLevel: readNum(o, 'lowerLevel', d.lowerLevel),
    screenImageId: sanitizePhotoId(o.screenImageId),
  })
}

const inRange = (v: unknown, [min, max]: Range): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max

/**
 * Medição de volume vinda de fora (registro antigo no banco, backup): forma e faixas conferidas.
 * Qualquer coisa estranha vira `null` ("não medido") e o áudio é medido de novo.
 */
export function sanitizeLoudness(raw: unknown): AssetLoudness | null {
  if (!isObj(raw)) return null
  switch (raw.status) {
    case 'measured':
      return inRange(raw.lufs, LIMITS.loudness) && inRange(raw.peak, LIMITS.peak)
        ? { status: 'measured', lufs: raw.lufs, peak: raw.peak }
        : null
    case 'silent':
      return { status: 'silent' }
    case 'tooLong':
      return { status: 'tooLong' }
    default:
      return null
  }
}

/** Cabeçalho do relatório do ECAD vindo de fora: campos de texto de até 200 caracteres, UF com 2 letras maiúsculas. */
export function sanitizeEcad(raw: unknown): EcadSettings {
  if (!isObj(raw)) return { ...DEFAULT_ECAD }
  const text = (key: keyof EcadSettings): string => readStr(raw, key, DEFAULT_ECAD[key], 200)
  return {
    interprete: text('interprete'),
    local: text('local'),
    cidade: text('cidade'),
    uf: readStr(raw, 'uf', '', 2).toUpperCase(),
    responsavel: text('responsavel'),
    telefone: text('telefone'),
  }
}

/**
 * Valida um projeto vindo de fora (banco ou backup). Campos inválidos recebem padrões;
 * retorna `null` se não for um projeto reconhecível ou se for de uma versão mais nova.
 */
export function sanitizeProject(raw: unknown): Project | null {
  if (!isObj(raw)) return null
  const version = raw.schemaVersion
  if (version !== undefined && version !== SCHEMA_VERSION) return null
  const id = readStr(raw, 'id', '', 100)
  if (!id) return null

  const cueIds = new Set<string>()
  const cues: Cue[] = []
  for (const item of Array.isArray(raw.cues) ? raw.cues : []) {
    const cue = sanitizeCue(item)
    if (!cue || cueIds.has(cue.id)) continue
    cueIds.add(cue.id)
    cues.push(cue)
  }

  const padIds = new Set<string>()
  const padSlots = new Set<string>()
  const pads: Pad[] = []
  for (const item of Array.isArray(raw.pads) ? raw.pads : []) {
    const pad = sanitizePad(item)
    if (!pad) continue
    const slotKey = `${pad.bank}:${pad.slot}`
    if (padIds.has(pad.id) || padSlots.has(slotKey)) continue
    padIds.add(pad.id)
    padSlots.add(slotKey)
    pads.push(pad)
  }

  const now = Date.now()
  const stored = sanitizeSettings(raw.settings)
  const lists = sanitizeLists(raw.lists, stored)
  // A sequência do evento espelha a primeira lista (é o que as versões anteriores leem).
  const settings = { ...stored, ...sequenceOf(lists[0]) }
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    name: readStr(raw, 'name', '', 200).trim() || 'Evento sem nome',
    createdAt: readNum(raw, 'createdAt', now),
    updatedAt: readNum(raw, 'updatedAt', now),
    cues: assignCuesToLists(cues, lists),
    lists,
    pads,
    settings,
    ecad: sanitizeEcad(raw.ecad),
  }
}
