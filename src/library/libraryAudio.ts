import { encodeWavInParts } from '../audio/wav'
import { guessAudioMime } from '../domain/validation'
import { slicePacer } from '../lib/pacer'
import { probeDuration } from '../services/assetService'
import { libraryFileUrl, type FileSound, type LibrarySound } from './catalog'
import { SYNTHS, type SynthId } from './synths'

// O áudio de um som da biblioteca, pronto para a prévia e para entrar no evento: o sintetizado vira
// WAV de 16 bits na hora; o de arquivo vem da pasta biblioteca/ (guardada no app para uso offline).

export interface LibraryAudio {
  blob: Blob
  /** Duração (s). */
  duration: number
}

/** Maior arquivo aceito da pasta da biblioteca: efeito é curto, mais que isto é arquivo errado. */
export const MAX_LIBRARY_FILE_BYTES = 20 * 1024 * 1024

/** Leitura de um som de arquivo (os testes trocam). */
export interface LibraryFileDeps {
  fetch(url: string): Promise<Response>
  probeDuration(blob: Blob): Promise<number>
}

const browserDeps: LibraryFileDeps = { fetch: (url) => fetch(url), probeDuration }

/** Gera um som sintetizado e grava em WAV estéreo de 16 bits (em partes, sem travar a tela). */
export async function renderSynth(id: SynthId): Promise<LibraryAudio> {
  const audio = SYNTHS[id]()
  const blob = await encodeWavInParts(audio.channels, audio.rate, { pause: slicePacer() })
  return { blob, duration: audio.channels[0].length / audio.rate }
}

/** Lê um som de arquivo da biblioteca. O tipo vem da extensão do catálogo, não do servidor. */
export async function readLibraryFile(sound: FileSound, deps: LibraryFileDeps = browserDeps): Promise<LibraryAudio> {
  const missing = `“${sound.name}” não está nos arquivos deste GoStage (${sound.file}).`
  let response: Response
  try {
    response = await deps.fetch(libraryFileUrl(sound))
  } catch {
    throw new Error(missing)
  }
  if (!response.ok) throw new Error(missing)
  const data = await response.arrayBuffer()
  if (data.byteLength === 0 || data.byteLength > MAX_LIBRARY_FILE_BYTES) {
    throw new Error(`“${sound.name}”: o arquivo da biblioteca está vazio ou grande demais.`)
  }
  const blob = new Blob([data], { type: guessAudioMime(sound.file) })
  let duration = 0
  try {
    duration = await deps.probeDuration(blob)
  } catch {
    // Cai na frase abaixo.
  }
  if (!(duration > 0) || !Number.isFinite(duration)) throw new Error(`“${sound.name}”: o navegador não conseguiu abrir este áudio.`)
  return { blob, duration }
}

/** Sons já prontos nesta abertura da janela (a prévia e o "Usar" do mesmo som não geram duas vezes). */
const ready = new Map<string, Promise<LibraryAudio>>()

/** O áudio de um som, gerado ou lido uma vez só enquanto a janela está aberta. Falha não fica guardada. */
export function loadLibraryAudio(sound: LibrarySound, deps?: LibraryFileDeps): Promise<LibraryAudio> {
  const cached = ready.get(sound.id)
  if (cached) return cached
  const task = sound.origin === 'sintetizado' ? renderSynth(sound.id) : readLibraryFile(sound, deps)
  ready.set(sound.id, task)
  task.catch(() => {
    if (ready.get(sound.id) === task) ready.delete(sound.id)
  })
  return task
}

/** Esquece os sons prontos (a janela fechou): a memória volta. */
export function forgetLibraryAudio(): void {
  ready.clear()
}
