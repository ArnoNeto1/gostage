/** Comportamento ao disparar uma cue do roteiro. */
export type TransitionMode = 'overlap' | 'fadeOutOthers' | 'crossfade'

/** Modo de disparo de um pad. */
export type PadMode = 'overlap' | 'retrigger' | 'toggle'

export type PadBank = 'A' | 'B'

/** Ducking por alternância (clica liga/desliga) ou "push-to-duck" (segura para abaixar). */
export type DuckMode = 'toggle' | 'push'

/**
 * O que o botão Abaixar (e o Abaixar tudo) faz, sem parar a música: 'fundo' desce até o volume do fundo e
 * segue tocando; 'mudo' desce até 0 e segue tocando; 'pausa' desce até 0 e pausa no lugar. O Subir volta.
 */
export type LowerMode = 'fundo' | 'mudo' | 'pausa'

export type TagId = 'entrada' | 'hino' | 'fundo' | 'homenagem' | 'encerramento' | 'vinheta' | 'outro'

export type PadColor = 'slate' | 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'cyan' | 'pink'

/**
 * Equalizador de 3 faixas: o ganho de cada uma em dB, de −12 a +12, em passos de 0,5 (0 = o som
 * como está). Graves: prateleira em 100 Hz; médios: sino em 1 kHz; agudos: prateleira em 8 kHz.
 */
export interface EqBands {
  low: number
  mid: number
  high: number
}

export type EqBand = keyof EqBands

/** Uma linha do roteiro (Bus A — trilhas). Tempos em segundos. */
export interface Cue {
  id: string
  assetId: string | null
  name: string
  /** Nota de deixa / script, exibida em destaque sob o título. */
  note: string
  /** Título da música, para o relatório do ECAD. Preenchido das etiquetas do arquivo; evento de versão anterior = vazio. */
  songTitle: string
  /** Autores (compositores) da música, para o relatório do ECAD. Evento de versão anterior = vazio. */
  songAuthors: string
  tag: TagId
  /** Ganho linear 0–1.5 (0–150%), para compensar arquivos gravados baixos. */
  volume: number
  /** Ponto de início (Trim In). */
  trimIn: number
  /** Ponto de fim (Trim Out); `null` = até o fim do arquivo. */
  trimOut: number | null
  fadeIn: number
  /** Fade-out padrão: usado ao chegar no Trim Out e quando outra cue "Fade Out Anterior" derruba esta. */
  fadeOut: number
  loop: boolean
  /**
   * Repetir trecho: ao chegar em `vampEnd` a faixa volta a `vampStart` e repete até o operador
   * apertar TOCAR; aí segue até o fim. Não convive com `loop`. Evento de versão anterior = desligado.
   */
  vamp: boolean
  /** Começo do trecho que repete (s, no arquivo). Vale com `vamp`. */
  vampStart: number
  /** Fim do trecho que repete (s, no arquivo). Vale com `vamp`. */
  vampEnd: number
  transition: TransitionMode
  /** Duração do crossfade (cue que entra e cues que saem) quando `transition = 'crossfade'`. */
  crossfadeDuration: number
  /** Emendar na próxima: perto do fim, a faixa seguinte do roteiro entra sozinha (transição cruzada). */
  autoFollow: boolean
  /** Duração da transição ao emendar (s, 1–12): a próxima entra quando falta isto. */
  autoFollowSeconds: number
  /**
   * Troca inteligente: ao emendar, a próxima entra no compasso (nas batidas do ritmo analisado).
   * Só vale com `autoFollow` e sem `loop`. Evento de versão anterior (sem o campo) = desligada.
   */
  smartFollow: boolean
  /**
   * Equalizador da faixa: em cada disparo, depois do volume e antes do barramento das músicas.
   * Vale também na prévia do editor. Evento de versão anterior (sem o campo) = 0 dB.
   */
  eq: EqBands
  /**
   * Passo programado (Volume, Esperar, Tocar juntas): a linha não é música, não tem áudio.
   * Ausente = música; evento de versão anterior = só músicas.
   */
  step?: CueStep
  /**
   * Linha de vídeo com som (telão): o som e a imagem vêm do arquivo na pasta `midia` do app Windows;
   * `assetId` fica `null`. Sem Loop, Repetir trecho nem Troca inteligente. Evento de versão anterior = ausente.
   */
  video?: VideoRef
  /** Imagem presa à música (só em música que não é vídeo): entra quando ela toca, sai quando para. Ausente = nada. */
  screen?: CueScreen
  /** Lista (aba) a que a linha pertence. Evento de versão anterior = a primeira lista. */
  listId: string
}

/**
 * Uma lista do evento (aba do roteiro), com a sua sequência. A ordem das faixas de uma lista é a ordem
 * delas em `Project.cues`. Os campos `sequence*` têm o sentido dos de `ProjectSettings`.
 */
export interface CueList {
  id: string
  /** De 1 a 40 caracteres; nomes repetidos são permitidos. */
  name: string
  sequenceFollow: boolean
  /** Segundos da emenda da lista (1 a 12). */
  sequenceFollowSeconds: number
  sequenceSmartFollow: boolean
  /** Recomeçar do início ao terminar (só vale com a sequência ligada). */
  loop: boolean
}

/** Passo: muda o volume das músicas que tocam (`target` = id da música; `null` = todas). */
export interface VolumeStep {
  kind: 'volume'
  target: string | null
  /** Nível final, 0–1. */
  level: number
  /** Duração da mudança (s, 0–30); 0 = na hora. */
  seconds: number
  /** Com nível 0: para a música ao chegar lá. */
  stopAtZero: boolean
}

/** Passo: espera antes de a linha de baixo entrar, contando do fim ou do começo da de cima. */
export interface WaitStep {
  kind: 'wait'
  seconds: number
  from: 'end' | 'start'
}

/** Passo: as `count` linhas logo abaixo tocam juntas. */
export interface GroupStep {
  kind: 'group'
  count: number
}

/** Passo: mostra uma foto no telão (`assetId` = id da foto no banco; `null` = ainda sem foto). */
export interface PhotoStep {
  kind: 'photo'
  assetId: string | null
}

/** Passo: várias fotos no telão, em ordem, `seconds` cada uma (2 a 60), repetindo do começo. */
export interface SlideshowStep {
  kind: 'slideshow'
  assetIds: string[]
  seconds: number
}

/** Vídeo guardado na pasta `midia` do app Windows (fora da cópia de segurança). */
export interface VideoRef {
  /** Nome do arquivo na pasta `midia` (‹id›.‹ext›). */
  file: string
  /** Duração em segundos (0 = desconhecida). */
  duration: number
}

/** Imagem presa a uma música: uma foto do banco ou um vídeo sem som em loop (na pasta `midia`). */
export type CueScreen = { kind: 'photo'; assetId: string } | { kind: 'video'; video: VideoRef }

export type CueStep = VolumeStep | WaitStep | GroupStep | PhotoStep | SlideshowStep
export type StepKind = CueStep['kind']

/** Um botão da mesa de efeitos (Bus B). A tecla de atalho vem do `slot`, pelo mapa de teclas do operador. */
export interface Pad {
  id: string
  bank: PadBank
  /** Posição 0–11 no banco (teclas 1–9, 0, Q, W no padrão). */
  slot: number
  assetId: string | null
  name: string
  /** Título da música, para o relatório do ECAD. Evento de versão anterior = vazio. */
  songTitle: string
  /** Autores (compositores) da música, para o relatório do ECAD. Evento de versão anterior = vazio. */
  songAuthors: string
  /** Entra no relatório do ECAD quando toca. Evento de versão anterior = fora. */
  ecad: boolean
  color: PadColor
  volume: number
  mode: PadMode
  /** Repetir: com corte, repete só o trecho entre o Começo e o Fim. */
  loop: boolean
  fadeIn: number
  fadeOut: number
  /** Começo do trecho que toca (s). */
  trimIn: number
  /** Fim do trecho que toca (s); `null` = até o fim do arquivo. */
  trimOut: number | null
}

export interface ProjectSettings {
  masterVolume: number
  /** Nível do Bus de trilhas com ducking ativo (ganho linear; 0.18 = 18%). */
  duckLevel: number
  duckAttack: number
  duckRelease: number
  duckMode: DuckMode
  fadeAllDuration: number
  /** Duração do botão de fade manual de um canal ativo. */
  manualFadeOut: number
  /** Crossfade entre o fim e o Trim In quando uma cue está em loop. */
  loopCrossfade: number
  /**
   * Nivelar o volume das músicas: cada faixa do roteiro recebe um ganho para chegar ao mesmo volume.
   * Evento novo nasce ligado; evento de versão anterior (sem o campo) abre desligado.
   */
  levelMusic: boolean
  /**
   * Equalizador do Geral (o som da sala): no barramento master, antes do limitador, para faixas e
   * efeitos. Não vale para a prévia no fone. Ajustável a qualquer hora.
   * Evento de versão anterior (sem o campo) = 0 dB.
   */
  masterEq: EqBands
  /**
   * Tocar o roteiro em sequência: com a chave ligada, toda faixa emenda na próxima com os segundos e
   * a troca inteligente do roteiro, no lugar dos ajustes de cada faixa. Evento anterior = desligada.
   */
  sequenceFollow: boolean
  /** Segundos da emenda do roteiro (1 a 12). Evento anterior = 6. */
  sequenceFollowSeconds: number
  /** Troca inteligente nas emendas do roteiro. Evento anterior = ligada. */
  sequenceSmartFollow: boolean
  /** O botão Abaixar (e o Abaixar tudo): o jeito de abaixar sem parar. Evento anterior = 'fundo'. */
  lowerMode: LowerMode
  /** Volume do fundo no jeito 'fundo' (ganho linear, de 0,05 a 0,5; 0,2 = 20%). Evento anterior = 0,2. */
  lowerLevel: number
  /** Tela fixa do telão: id da imagem no banco; `null` = preta. Evento de versão anterior = preta. */
  screenImageId: string | null
}

/** O cabeçalho do relatório do ECAD que vale para o evento todo (o nome do evento e o dia vêm de outro lugar). */
export interface EcadSettings {
  interprete: string
  local: string
  cidade: string
  uf: string
  responsavel: string
  telefone: string
}

/** Um evento (formatura, ensaio...) com roteiro, pads e configurações. */
export interface Project {
  schemaVersion: 1
  id: string
  name: string
  createdAt: number
  updatedAt: number
  cues: Cue[]
  /**
   * Listas (abas) do evento, na ordem das abas; pelo menos uma. `settings.sequence*` espelham a primeira,
   * para versões anteriores. Evento de versão anterior = uma lista "Roteiro".
   */
  lists: CueList[]
  pads: Pad[]
  settings: ProjectSettings
  /** Cabeçalho do relatório do ECAD. Evento de versão anterior (sem o campo) abre com os padrões. */
  ecad?: EcadSettings
}

export interface ProjectSummary {
  id: string
  name: string
  updatedAt: number
  cueCount: number
  padCount: number
}

/**
 * Volume medido de um áudio (ITU-R BS.1770-4 / EBU R128), usado por "Nivelar o volume das músicas":
 * - 'measured': loudness integrada (LUFS) e pico de amostra (dBFS);
 * - 'silent': nada passou do gate (silêncio ou menos de 0,4 s) — toca sem ajuste;
 * - 'tooLong': não medido — toca sem ajuste. Longo demais para decodificar inteiro, sem duração
 *   conhecida (decodificar sem limite pode derrubar o app) ou que não terminou a análise duas vezes
 *   seguidas (o app caiu no meio dela).
 */
export type AssetLoudness =
  | { status: 'measured'; lufs: number; peak: number }
  | { status: 'silent' }
  | { status: 'tooLong' }

/**
 * Forma de onda de um áudio, para o editor: o tempo dividido em "bins" iguais (≈ 50 ms, de 400 a
 * 12 000 por áudio) e, em cada um, o pico e o RMS com os canais juntos, em dB quantizado num byte
 * (0 = −60 dBFS ou menos, 255 = 0 dBFS).
 */
export interface AssetWaveform {
  /** Duração analisada (s): o bin `i` cobre de `i` a `i + 1` vezes `duration / bins`. */
  duration: number
  /** Pico de cada bin: a maior |amostra| entre os canais. */
  peak: Uint8Array
  /** RMS de cada bin: a média dos quadrados das amostras de todos os canais. */
  rms: Uint8Array
}

/**
 * Ritmo de um áudio (batidas e tempos fortes), calculado em segundo plano e guardado só neste
 * computador. `skipped` = longo demais ou sem duração conhecida; `failed` = a análise derrubou o app
 * duas vezes seguidas (não tenta de novo). Tempos em segundos, em ordem crescente.
 */
export type AssetRhythm =
  | { status: 'analyzed'; version: number; beats: Float32Array; downbeats: Float32Array; strength: Uint8Array }
  | { status: 'skipped'; version: number }
  | { status: 'failed'; version: number }

/** Análise de um áudio (uma decodificação só): o volume medido e a forma de onda. */
export interface AssetAnalysis {
  loudness: AssetLoudness
  /** `null` = não calculada (arquivo longo demais ou sem duração conhecida). */
  waveform: AssetWaveform | null
}

/** Metadados de um arquivo de áudio importado (sem o conteúdo). */
export interface AssetMeta {
  id: string
  projectId: string
  name: string
  mimeType: string
  size: number
  /** Duração em segundos (0 = desconhecida). */
  duration: number
  createdAt: number
  /** Volume medido; `null` = ainda não medido (a fila de medição cuida dele). */
  loudness: AssetLoudness | null
  /**
   * Forma de onda do editor; `null` ou ausente = ainda não calculada (a fila de medição cuida dela).
   * Fica só no banco deste computador: não vai na cópia de segurança (é recalculada ao importar).
   */
  waveform?: AssetWaveform | null
  /**
   * Ritmo do áudio (Emendar inteligente); `null` ou ausente = ainda não analisado (a fila cuida dele).
   * Fica só no banco deste computador: não vai na cópia de segurança (é recalculado ao importar).
   */
  rhythm?: AssetRhythm | null
}

/**
 * Áudio completo: metadados, análise e o arquivo. No banco, o arquivo e a análise ficam em stores
 * separadas (persistence/db.ts): mudar a análise nunca regrava o arquivo. Assets são imutáveis:
 * arquivo novo = id novo.
 */
export interface AssetRecord extends AssetMeta {
  blob: Blob
}
