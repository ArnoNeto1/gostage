export type ChannelStatus = 'loading' | 'playing' | 'paused' | 'fading' | 'stopping' | 'ended' | 'error'

/** Estado discreto de um canal do roteiro (muda só em eventos de ciclo de vida). */
export interface ChannelInfo {
  id: string
  cueId: string
  name: string
  status: ChannelStatus
  loop: boolean
  /** Fader ao vivo do canal (ganho linear 0–1.5). */
  volume: number
  startedAt: number
}

/** Tempos de um canal, preenchidos por frame sem alocar. */
export interface ChannelTiming {
  /** Posição absoluta no arquivo (s). */
  position: number
  /** Desde o Trim In (s). */
  elapsed: number
  /** Até o fim efetivo (s); Infinity se a duração for desconhecida. */
  remaining: number
  length: number
  regionStart: number
  regionEnd: number
}

export function createChannelTiming(): ChannelTiming {
  return { position: 0, elapsed: 0, remaining: 0, length: 0, regionStart: 0, regionEnd: 0 }
}

export type EngineContextState = 'inactive' | 'running' | 'suspended' | 'interrupted' | 'closed'

export interface OutputDevice {
  /** '' = saída padrão do sistema. */
  deviceId: string
  label: string
  /**
   * Aparelho físico ('' = o navegador não informa). O apelido do Chrome (padrão do sistema,
   * comunicação) tem o do aparelho por trás dele; as saídas de uma mesma interface também o dividem.
   */
  groupId: string
}

export interface OutputState {
  supported: boolean
  /** Saída escolhida ('' = padrão do sistema). */
  deviceId: string
  devices: OutputDevice[]
  /** O navegador só revela os nomes após permissão de microfone. */
  labelsAvailable: boolean
  /** A saída escolhida sumiu (ex.: interface USB desconectada) — tocando na padrão. */
  missing: boolean
}

/** Para onde vai a prévia do editor: caixas do evento, fone do operador ou lugar nenhum (fone ausente). */
export type PreviewRoute = 'main' | 'phones' | 'unavailable'

/**
 * O que a prévia do editor toca: o começo do trecho ('start'), o final dele ('end') ou, com um
 * número, a partir daquele ponto do arquivo (s), ignorando o trecho (clique na forma de onda).
 */
export type PreviewPart = 'start' | 'end' | number

/** Prévia no fone: preferências desta máquina e estado do fone. */
export interface PreviewState {
  /** Fone escolhido: '' = mesmas caixas do evento; 'default' = saída padrão do sistema. */
  deviceId: string
  /** Volume da prévia no fone (0–1). Não passa pelo volume Geral. */
  volume: number
  /** O fone sumiu ou falhou: a prévia fica indisponível até ele voltar ou a escolha mudar. */
  missing: boolean
  route: PreviewRoute
}

export interface EngineNotice {
  id: number
  at: number
  level: 'error' | 'warning'
  scope: 'cue' | 'pad' | 'output' | 'context' | 'asset'
  message: string
  refId?: string
}

export interface EngineSnapshot {
  ready: boolean
  contextState: EngineContextState
  sampleRate: number
  /** Latências do AudioContext (s). */
  baseLatency: number
  outputLatency: number
  channels: ChannelInfo[]
  /** padId → vozes soando. */
  padVoices: Record<string, number>
  /** Canais do roteiro + vozes de pads soando agora. */
  activeCount: number
  duckActive: boolean
  armedCueId: string | null
  output: OutputState
  preview: PreviewState
  lastNotice: EngineNotice | null
}

/** Leitura dos medidores pós-limiter (valores lineares). */
export interface MeterReading {
  rmsL: number
  rmsR: number
  peakL: number
  peakR: number
  /** Redução de ganho do limiter (dB, ≤ 0). */
  reductionDb: number
  clip: boolean
}

export function createMeterReading(): MeterReading {
  return { rmsL: 0, rmsR: 0, peakL: 0, peakR: 0, reductionDb: 0, clip: false }
}
