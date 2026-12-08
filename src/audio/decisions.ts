import { FLAT_EQ } from '../domain/defaults'
import type { AssetLoudness, Cue, Pad, PadMode, TransitionMode } from '../domain/types'
import { LEVELING, PAD_MAX_SECONDS, PAD_UNKNOWN_MAX_BYTES } from './constants'
import type { OutputDevice, PreviewPart, PreviewRoute } from './types'
import { vampWindow } from './vampTurn'

// Regras puras do motor (sem Web Audio) — testadas em tests/decisions.test.ts.

export type PadAction = 'start' | 'restart' | 'stop'

/** O que um toque no pad faz, dado o modo e quantas vozes dele estão soando. */
export function padTriggerAction(mode: PadMode, activeVoices: number): PadAction {
  switch (mode) {
    case 'overlap':
      return 'start'
    case 'retrigger':
      return activeVoices > 0 ? 'restart' : 'start'
    case 'toggle':
      return activeVoices > 0 ? 'stop' : 'start'
  }
}

export type OthersFade =
  | { kind: 'none' }
  /** Cada cue que já toca sai com o próprio Fade-Out padrão. */
  | { kind: 'ownFadeOut' }
  | { kind: 'fixed'; duration: number }

export interface TransitionPlan {
  /** Fade-in da cue que entra (s). */
  fadeIn: number
  /** O que acontece com as cues do roteiro que já estão tocando. */
  others: OthersFade
}

/** Plano de disparo de uma cue. Transições só afetam o roteiro (Bus A), nunca os pads. */
export function planTransition(cue: {
  transition: TransitionMode
  fadeIn: number
  crossfadeDuration: number
}): TransitionPlan {
  switch (cue.transition) {
    case 'overlap':
      return { fadeIn: cue.fadeIn, others: { kind: 'none' } }
    case 'fadeOutOthers':
      return { fadeIn: cue.fadeIn, others: { kind: 'ownFadeOut' } }
    case 'crossfade':
      return { fadeIn: cue.crossfadeDuration, others: { kind: 'fixed', duration: cue.crossfadeDuration } }
  }
}

export interface PlayRegion {
  start: number
  end: number
  length: number
}

/**
 * Região efetiva de reprodução. `duration` ≤ 0 ou NaN = desconhecida (fim = Trim Out ou Infinity).
 * Trim Out inválido (≤ Trim In) é ignorado; Trim In além do fim do arquivo volta para 0.
 */
export function playRegion(duration: number, trimIn: number, trimOut: number | null): PlayRegion {
  const known = Number.isFinite(duration) && duration > 0
  const fileEnd = known ? duration : Number.POSITIVE_INFINITY
  let start = Number.isFinite(trimIn) && trimIn > 0 ? trimIn : 0
  if (known && start >= fileEnd) start = 0
  let end = trimOut !== null && Number.isFinite(trimOut) ? Math.min(trimOut, fileEnd) : fileEnd
  if (!(end > start)) end = fileEnd
  return { start, end, length: end - start }
}

/**
 * Progresso 0–1 dentro do trecho, `elapsed` segundos depois de a voz começar (no Começo).
 * Sem repetir, para em 1. Repetindo, a primeira volta toca o trecho inteiro e as seguintes recomeçam
 * em `loopStart` (0 sem emenda cruzada; com emenda, o começo já soou misturado no fim da volta
 * anterior — ver `crossfadeLoopTail`). Trecho inválido = 0.
 */
export function regionProgress(elapsed: number, length: number, loop: boolean, loopStart = 0): number {
  if (!(length > 0) || !Number.isFinite(length)) return 0
  const t = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0
  if (!loop) return Math.min(1, t / length)
  if (t < length) return t / length
  const start = Number.isFinite(loopStart) && loopStart > 0 && loopStart < length ? loopStart : 0
  return (start + ((t - length) % (length - start))) / length
}

/**
 * Emenda cruzada da repetição de um efeito, feita uma vez na cópia do trecho (um canal): nas últimas
 * `fadeFrames` amostras, o fim sai enquanto o começo do trecho entra. A voz toca da amostra 0 até o
 * fim e cada volta recomeça em `fadeFrames` — o começo já soou misturado —, então a volta não estala
 * nem em música que não foi feita para repetir. A última amostra é só o começo (a de índice
 * `fadeFrames − 1`): a volta cai exatamente na seguinte.
 *
 * O nível não muda na emenda, qualquer que seja o som: a lei dos ganhos segue a correlação ρ entre os
 * dois trechos que se misturam (as últimas e as primeiras `fadeFrames` amostras), medida aqui, em cada
 * canal. Com θ de 0 a 90° ao longo da emenda, o fim sai com cos θ / √(1 + ρ·sen 2θ) e o começo entra
 * com sen θ / √(1 + ρ·sen 2θ). Sem correlação (ρ = 0: ruído, aplausos) é a lei de potência constante
 * (cos/sen), a da emenda das faixas; em fase (ρ = 1: o tom de 1 kHz da passagem de som, de ciclos
 * exatos) é a soma linear, de nível constante — com cos/sen, o meio da emenda subiria +3 dB (√2).
 * Correlação negativa conta como 0.
 */
export function crossfadeLoopTail(samples: Float32Array, fadeFrames: number): void {
  const n = samples.length
  const m = Math.min(Math.floor(fadeFrames), Math.floor(n / 2))
  const rho = loopSeamCorrelation(samples, m)
  for (let i = 0; i < m; i++) {
    const x = ((i + 1) / m) * (Math.PI / 2)
    const norm = 1 / Math.sqrt(1 + rho * Math.sin(2 * x))
    samples[n - m + i] = (samples[n - m + i] * Math.cos(x) + samples[i] * Math.sin(x)) * norm
  }
}

/**
 * Correlação normalizada entre as últimas `m` amostras e as `m` primeiras, limitada a 0–1. Silêncio
 * num dos trechos (0/0) ou amostra inválida dá 0, nunca NaN: a conta não estraga a emenda inteira.
 */
function loopSeamCorrelation(samples: Float32Array, m: number): number {
  const start = samples.length - m
  let cross = 0
  let endPower = 0
  let beginPower = 0
  for (let i = 0; i < m; i++) {
    const end = samples[start + i]
    const begin = samples[i]
    cross += end * begin
    endPower += end * end
    beginPower += begin * begin
  }
  const rho = cross / Math.sqrt(endPower * beginPower)
  return rho > 0 ? Math.min(1, rho) : 0
}

/**
 * Por que um áudio não pode ser efeito, ou `null` se pode. Efeito toca de um AudioBuffer: o arquivo
 * inteiro decodificado na RAM. Longo demais (ou grande e sem duração conhecida) derrubaria o app.
 */
export function padSizeProblem(duration: number, bytes: number): string | null {
  if (Number.isFinite(duration) && duration > 0) {
    if (duration <= PAD_MAX_SECONDS) return null
    return `um efeito de ${Math.round(duration / 60)} min é longo demais (o limite é ${PAD_MAX_SECONDS / 60} min): use o arquivo como faixa do roteiro.`
  }
  if (!(bytes > PAD_UNKNOWN_MAX_BYTES)) return null
  return `sem duração conhecida e com ${Math.round(bytes / (1024 * 1024))} MB, é grande demais para efeito: use o arquivo como faixa do roteiro.`
}

/** Crossfade do loop: o valor pedido, limitado a 1/4 da região. */
export function loopCrossfadeFor(regionLength: number, requested: number): number {
  if (!Number.isFinite(regionLength) || regionLength <= 0) return 0
  const wanted = Number.isFinite(requested) && requested > 0 ? requested : 0
  return Math.min(wanted, regionLength / 4)
}

/**
 * Fade automático ao chegar no fim da região. Só existe quando há Trim Out antes do fim real
 * do arquivo — um arquivo que termina naturalmente não precisa de fade. Limitado à metade da região.
 */
export function autoEndFade(region: PlayRegion, trimOut: number | null, duration: number, fadeOut: number): number {
  if (trimOut === null || !Number.isFinite(region.length)) return 0
  if (Number.isFinite(duration) && duration > 0 && trimOut >= duration - 0.05) return 0
  return Math.max(0, Math.min(fadeOut, region.length / 2))
}

/** Prefixo do id de canais de prévia (não marcam "já tocada" nem aparecem na linha da cue). */
export const PREVIEW_PREFIX = 'preview:'

export const isPreviewId = (cueId: string): boolean => cueId.startsWith(PREVIEW_PREFIX)

/** A prévia de um ponto do arquivo começa, no máximo, isto antes do fim (s): o trecho nunca fica vazio. */
const PREVIEW_FROM_MIN = 0.1

/** "Ouvir a volta": quanto a prévia toca antes do fim do trecho e depois do começo dele (s). */
export const TURN_PREVIEW_SECONDS = 3

/** "Ouvir a volta": onde a prévia abre, o fim do trecho e onde ela para depois da volta (s, no arquivo). */
export interface TurnPreview {
  from: number
  end: number
  stopAt: number
}

/**
 * "Ouvir a volta": de `max(vampStart, vampEnd − 3)` até 3 s depois de vampStart, passando por uma volta. O
 * trecho é o que o motor repete (preso à região tocada); sem trecho válido, `null` (não há volta para ouvir).
 */
export function turnPreview(cue: Cue, duration: number): TurnPreview | null {
  if (!cue.vamp) return null
  const window = vampWindow(cue.vampStart, cue.vampEnd, playRegion(duration, cue.trimIn, cue.trimOut))
  if (!window) return null
  return {
    from: Math.max(window.start, window.end - TURN_PREVIEW_SECONDS),
    end: window.end,
    stopAt: window.start + TURN_PREVIEW_SECONDS,
  }
}

/**
 * Cue temporária para a prévia do editor: `seconds` a partir do Trim In ('start'), o trecho final
 * até o Trim Out ('end') ou `seconds` a partir de um ponto do arquivo (número, em s), ignorando o
 * trecho — o clique na forma de onda. Sem loop e sem transição. 'turn' ("Ouvir a volta") fica com o
 * corte e o trecho da faixa: onde ela abre e onde para (`turnPreview`) ficam com a PreviewOutput.
 */
export function buildPreviewCue(cue: Cue, part: PreviewPart, seconds: number, duration: number): Cue {
  let start = cue.trimIn
  let stop: number | null = cue.trimOut
  if (typeof part === 'number') {
    const known = Number.isFinite(duration) && duration > 0
    const from = Number.isFinite(part) && part > 0 ? part : 0
    start = known ? Math.min(from, Math.max(0, duration - PREVIEW_FROM_MIN)) : from
    stop = known ? Math.min(duration, start + seconds) : start + seconds
  } else if (part !== 'turn') {
    const region = playRegion(duration, cue.trimIn, cue.trimOut)
    const end = Number.isFinite(region.end) ? region.end : region.start + seconds
    start = part === 'start' ? region.start : Math.max(region.start, end - seconds)
    stop = part === 'start' ? Math.min(end, start + seconds) : end
  }
  return {
    ...cue,
    id: `${PREVIEW_PREFIX}${cue.id}`,
    name: `Prévia: ${cue.name}`,
    trimIn: start,
    trimOut: stop,
    loop: false,
    // A prévia comum toca a região reta; só "Ouvir a volta" mantém o trecho (a volta vai a vampStart).
    vamp: part === 'turn' && cue.vamp,
    transition: 'overlap',
    fadeIn: 0,
    fadeOut: 0.5,
    autoFollow: false,
  }
}

/**
 * Cue temporária montada de um efeito, para a prévia do editor de efeito (que toca na PreviewOutput,
 * como a das faixas): mesmo id (a prévia vira `preview:<id do efeito>`), áudio, corte e volume. Efeito
 * não tem equalizador próprio (só o do Geral, nas caixas do evento).
 */
export function padPreviewCue(pad: Pad): Cue {
  return {
    id: pad.id,
    assetId: pad.assetId,
    name: pad.name,
    note: '',
    songTitle: pad.songTitle,
    songAuthors: pad.songAuthors,
    tag: 'outro',
    volume: pad.volume,
    trimIn: pad.trimIn,
    trimOut: pad.trimOut,
    fadeIn: 0,
    fadeOut: 0.5,
    loop: false,
    vamp: false,
    vampStart: 0,
    vampEnd: 0,
    transition: 'overlap',
    crossfadeDuration: 0.5,
    autoFollow: false,
    autoFollowSeconds: 1,
    smartFollow: false,
    eq: FLAT_EQ,
    // A prévia do efeito não é de lista nenhuma.
    listId: '',
  }
}

/** No seletor da prévia, '' já quer dizer "mesmas caixas do evento": a saída padrão do sistema vira 'default'. */
export const PREVIEW_SYSTEM_DEFAULT = 'default'

/** Valor da opção do seletor da prévia para uma saída da lista ('' na lista = padrão do sistema). */
export const previewOptionId = (outputId: string): string => outputId || PREVIEW_SYSTEM_DEFAULT

/** Saída para o setSinkId do contexto do fone ('' = padrão do sistema). */
export const previewSinkId = (deviceId: string): string => (deviceId === PREVIEW_SYSTEM_DEFAULT ? '' : deviceId)

/**
 * Para onde vai a prévia do editor. Sem fone escolhido (''), nas caixas do evento, como sempre.
 * Com fone, só nele: se o navegador não escolhe a saída ou o fone sumiu/falhou, fica indisponível —
 * nunca cai na saída padrão, que pode ser a do público.
 */
export function previewRoute(deviceId: string, supported: boolean, missing: boolean): PreviewRoute {
  if (deviceId === '') return 'main'
  return supported && !missing ? 'phones' : 'unavailable'
}

/** Apelidos do Chrome para outra saída: a padrão do sistema ('' na lista, 'default' no fone) e a de comunicação. */
const SYSTEM_ALIASES: ReadonlySet<string> = new Set(['', PREVIEW_SYSTEM_DEFAULT])
const COMMUNICATIONS = 'communications'
const isOutputAlias = (deviceId: string): boolean => SYSTEM_ALIASES.has(deviceId) || deviceId === COMMUNICATIONS

/**
 * Id do aparelho de verdade por trás de uma saída. O Chrome lista o mesmo aparelho duas ou três
 * vezes: o apelido "Padrão - X" ('default', que a lista guarda como ''), às vezes "Comunicações - X"
 * ('communications') e X com o id dele. O aparelho real é a entrada que não é apelido, com o mesmo
 * groupId do apelido e com o nome contido no dele. O groupId sozinho não basta: as duas saídas de
 * uma interface USB (Line 1-2 nas caixas, Line 3-4 no fone) dividem o mesmo groupId.
 * Sem dados para resolver (nomes escondidos, sem groupId, nenhum candidato ou empate), devolve o
 * apelido: '' e 'default' viram 'default'. Id que não é apelido volta como está.
 */
export function resolveOutputId(deviceId: string, devices: readonly OutputDevice[]): string {
  if (!isOutputAlias(deviceId)) return deviceId
  const alias = deviceId === COMMUNICATIONS ? COMMUNICATIONS : PREVIEW_SYSTEM_DEFAULT
  const entry = devices.find((d) => (alias === COMMUNICATIONS ? d.deviceId === COMMUNICATIONS : SYSTEM_ALIASES.has(d.deviceId)))
  if (!entry || !entry.groupId || !entry.label) return alias
  const candidates = devices.filter(
    (d) =>
      !isOutputAlias(d.deviceId) &&
      d.groupId === entry.groupId &&
      d.label !== '' &&
      d.label.length < entry.label.length &&
      entry.label.includes(d.label),
  )
  // Um nome contido em outro ("X" e "X 2"): vale o mais comprido, o mais específico. Empate: não dá para saber.
  const longest = Math.max(0, ...candidates.map((d) => d.label.length))
  const best = candidates.filter((d) => d.label.length === longest)
  return best.length === 1 ? best[0].deviceId : alias
}

/**
 * O fone escolhido é a mesma saída do evento? (aí o público também ouve a prévia.) Compara os
 * aparelhos de verdade (ver `resolveOutputId`): 'default' e o id real de X são o mesmo fone, se X é
 * a saída padrão do sistema. Sem a lista, compara os ids como vieram.
 */
export function previewSharesEventOutput(
  previewDeviceId: string,
  eventDeviceId: string,
  devices: readonly OutputDevice[] = [],
): boolean {
  if (previewDeviceId === '') return false
  return resolveOutputId(previewDeviceId, devices) === resolveOutputId(eventDeviceId, devices)
}

/** Ids e nomes de aparelho do navegador têm dezenas de caracteres; muito além disso é dado estranho. */
export const MAX_DEVICE_ID_LENGTH = 256

/** Fone da prévia lido do banco: id de saída, ou '' (mesmas caixas) para dado antigo ou estranho. */
export function sanitizePreviewDevice(value: unknown): string {
  return typeof value === 'string' && value.length <= MAX_DEVICE_ID_LENGTH ? value : ''
}

/** Volume da prévia lido do banco: 0–1; ausente ou inválido = 100%. */
export function sanitizePreviewVolume(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1
}

/**
 * "Emendar na próxima": a próxima faixa entra quando faltam `seconds` (limitado à metade da
 * região) e a transição cruzada dura o que ainda falta tocar. Retorna essa duração, ou `null`
 * se ainda não é hora (ou se não dá para saber o fim).
 */
export function followCrossfade(seconds: number, regionLength: number, remaining: number): number | null {
  if (!(seconds > 0) || !(regionLength > 0) || !Number.isFinite(regionLength) || !Number.isFinite(remaining)) return null
  const lead = Math.min(seconds, regionLength / 2)
  return remaining <= lead ? Math.max(0, remaining) : null
}

/**
 * "Nivelar o volume das músicas": ajuste (dB) que leva a faixa ao alvo (−16 LUFS), limitado a
 * ±12 dB. O teto pelo pico (como no ReplayGain) só limita o REFORÇO: uma faixa baixa sobe até o
 * pico encostar em −1 dBFS, mas nunca desce por causa do pico (isso a deixaria ainda mais baixa
 * que as outras; excessos ficam com o limitador do Geral). Faixa alta desce inteira até o alvo.
 * Áudio não medido, silencioso ou longo demais = 0 dB (toca como está).
 */
export function levelingGainDb(loudness: AssetLoudness | null | undefined): number {
  if (loudness?.status !== 'measured') return 0
  const toTarget = LEVELING.targetLufs - loudness.lufs
  const wanted = toTarget > 0 ? Math.min(toTarget, Math.max(0, LEVELING.peakCeilingDb - loudness.peak)) : toTarget
  if (!Number.isFinite(wanted)) return 0
  return Math.min(LEVELING.maxGainDb, Math.max(-LEVELING.maxGainDb, wanted))
}

/** Guarda anti-clique-duplo (ver `createTriggerGuard`). */
export interface TriggerGuard {
  /** `true` se o disparo está liberado (e marca agora); `false` se a mesma chave disparou há menos da janela. */
  (key: string): boolean
  /** Marca agora, liberado ou não: a janela da chave recomeça (quem passou por cima da trava a renova). */
  mark(key: string): void
}

/**
 * Guarda anti-clique-duplo. Retorna `true` se o disparo está liberado;
 * `false` se a mesma chave disparou há menos de `windowMs`.
 */
export function createTriggerGuard(windowMs: number, clock: () => number = () => performance.now()): TriggerGuard {
  const last = new Map<string, number>()
  const mark = (key: string, t = clock()): void => {
    last.set(key, t)
    // Só importam disparos dentro da janela: poda para o mapa não crescer a sessão inteira.
    if (last.size > 64) {
      for (const [k, at] of last) if (t - at >= windowMs) last.delete(k)
    }
  }
  const guard = (key: string): boolean => {
    const t = clock()
    const prev = last.get(key)
    if (prev !== undefined && t - prev < windowMs) return false
    mark(key, t)
    return true
  }
  return Object.assign(guard, { mark: (key: string) => mark(key) })
}
