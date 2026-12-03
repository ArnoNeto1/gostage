import { blobReader, readTrackKinds } from '../audio/mp4Tracks'
import { encodeWavInParts } from '../audio/wav'
import { fileExtension } from '../domain/validation'
import { slicePacer } from '../lib/pacer'
import { downmix } from './stemDecode'

// Vídeo (MP4, M4V, MOV) no roteiro e nos efeitos (testado em tests/videoAudio.test.ts): só o som
// entra. Na importação o vídeo é decodificado uma vez e o som vira um WAV de 16 bits a 44,1 kHz; o
// vídeo em si não é guardado. Assim o banco e as cópias de segurança não carregam a imagem, e o resto
// do app (corte, nivelamento, forma de onda, separação de voz) trata esse som como qualquer áudio.

/** Taxa do WAV extraído (Hz): a do CD e a da separação de voz. */
export const VIDEO_AUDIO_SAMPLE_RATE = 44100
/** Vídeo mais longo que isto não entra (s): o som inteiro é decodificado na memória de uma vez. */
export const MAX_VIDEO_SECONDS = 20 * 60
/** Arquivo de vídeo maior que isto não entra (bytes): a decodificação carrega o arquivo inteiro na memória. */
export const MAX_VIDEO_BYTES = 600 * 1024 * 1024
/** O que a interface mostra enquanto o som do vídeo é extraído. */
export const VIDEO_PROGRESS = 'Extraindo o áudio do vídeo…'

const USE_CONVERTER = 'Extraia o áudio num conversor (MP3 ou WAV) e importe só o áudio.'
const NO_AUDIO = 'o vídeo não tem som (nenhuma faixa de áudio).'

/** Falha com a frase pronta para o operador (quem chama põe o nome do arquivo antes). */
export class VideoAudioError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoAudioError'
  }
}

/** Som decodificado, do jeito que o WAV lê (o AudioBuffer do navegador serve). */
export interface DecodedAudio {
  readonly numberOfChannels: number
  readonly length: number
  readonly sampleRate: number
  getChannelData(channel: number): Float32Array
}

/** O que a extração usa de fora (os testes trocam). */
export interface VideoAudioDeps {
  /** Duração pelo metadata, sem decodificar (0 = desconhecida); rejeita se o navegador não abre o arquivo. */
  probeDuration(file: Blob): Promise<number>
  /** Tipos das faixas do vídeo ('soun' = áudio); `null` = não deu para saber. */
  readTracks(file: Blob): Promise<string[] | null>
  /** Decodifica o som a 44,1 kHz, em mono ou estéreo. */
  decode(data: ArrayBuffer): Promise<DecodedAudio>
  /** Pausa entre as partes do WAV; sem ela, cede a vez à interface a cada ~8 ms de trabalho. */
  pause?: () => Promise<void>
}

/** Contexto só para decodificar (nunca abre a placa de som): um para a sessão toda. */
let decoder: OfflineAudioContext | null = null

/** Leitura das faixas e decodificação de verdade, no navegador (a duração vem de quem chama). */
export const browserVideoDecoding: Omit<VideoAudioDeps, 'probeDuration'> = {
  readTracks: (file) => readTrackKinds(blobReader(file), file.size),
  async decode(data) {
    decoder ??= new OfflineAudioContext({ numberOfChannels: 2, length: 1, sampleRate: VIDEO_AUDIO_SAMPLE_RATE })
    const decoded = await decoder.decodeAudioData(data)
    // 5.1 e afins viram estéreo (o WAV fica com um terço do tamanho); mono fica mono.
    return decoded.numberOfChannels > 2 ? downmix(decoded) : decoded
  },
}

/** Nome do WAV: o do vídeo, com .wav no lugar da extensão. */
export function videoAudioName(videoName: string): string {
  const base = videoName.replace(/\.[^./\\]{1,8}$/, '').trim()
  return `${base || 'Vídeo'}.wav`
}

/** Vídeo grande demais para decodificar? `null` = cabe. */
export function videoSizeProblem(bytes: number): string | null {
  return bytes > MAX_VIDEO_BYTES ? `o vídeo passa de 600 MB e não cabe na memória para extrair o som. ${USE_CONVERTER}` : null
}

/** Duração desconhecida ou acima de 20 min? `null` = pode extrair. */
export function videoDurationProblem(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return `não deu para saber a duração do vídeo. ${USE_CONVERTER}`
  if (seconds <= MAX_VIDEO_SECONDS) return null
  return `o vídeo tem ${Math.ceil(seconds / 60)} min, e o limite para extrair o som é de 20 min. ${USE_CONVERTER}`
}

/** O navegador não leu o som. O .mov é tentativa: nem todo .mov abre no Chromium. */
function unreadable(name: string): string {
  return fileExtension(name) === '.mov'
    ? 'o navegador não conseguiu ler o som deste .mov (nem todo .mov abre). Converta o vídeo para MP4 ou extraia o áudio num conversor.'
    : `o navegador não conseguiu ler o som deste vídeo. ${USE_CONVERTER}`
}

export interface ExtractedAudio {
  /** O WAV, com o nome do vídeo. */
  file: File
  /** Duração exata do som (s). */
  duration: number
}

/**
 * Extrai o som do vídeo como WAV PCM 16-bit. Antes de ler o arquivo inteiro, recusa o vídeo sem
 * faixa de áudio e o que passa dos limites: 600 MB, 20 min e o `check` de quem chama (o limite dos
 * efeitos, por exemplo). As falhas saem como VideoAudioError, com a frase para o operador.
 */
export async function extractVideoAudio(
  video: File,
  deps: VideoAudioDeps,
  check?: (seconds: number) => string | null,
): Promise<ExtractedAudio> {
  const tooBig = videoSizeProblem(video.size)
  if (tooBig) throw new VideoAudioError(tooBig)
  const tracks = await deps.readTracks(video).catch(() => null)
  if (tracks && !tracks.includes('soun')) throw new VideoAudioError(NO_AUDIO)
  let seconds: number
  try {
    seconds = await deps.probeDuration(video)
  } catch {
    throw new VideoAudioError(unreadable(video.name))
  }
  const limit = videoDurationProblem(seconds) ?? check?.(seconds) ?? null
  if (limit) throw new VideoAudioError(limit)

  let audio: DecodedAudio
  try {
    audio = await deps.decode(await video.arrayBuffer())
  } catch {
    throw new VideoAudioError(unreadable(video.name))
  }
  if (audio.length === 0 || audio.numberOfChannels === 0) throw new VideoAudioError(NO_AUDIO)
  const channels = Array.from({ length: audio.numberOfChannels }, (_, channel) => audio.getChannelData(channel))
  // Em partes, cedendo a vez à interface: num vídeo longo, gravar de uma vez congelaria a tela.
  const wav = await encodeWavInParts(channels, audio.sampleRate, { pause: deps.pause ?? slicePacer() })
  return {
    file: new File([wav], videoAudioName(video.name), { type: 'audio/wav' }),
    duration: audio.length / audio.sampleRate,
  }
}
