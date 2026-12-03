import { encodeWavInParts } from '../audio/wav'
import type { LibraryAudio } from './libraryAudio'
import { SYNTHS, isSynthId, type SynthId } from './synths'

// A conta de um som sintetizado da biblioteca: gerar e gravar em WAV estéreo de 16 bits. Feita no
// worker da síntese (synth.worker.ts) e, sem ele, na thread da página (libraryAudio.ts). Não importa
// nada da página: entra inteira no worker. Testada em tests/libraryAudio.test.ts.

/** Pedido ao worker da síntese: o id da receita. */
export interface SynthRequest {
  id: SynthId
}

/** Resposta do worker da síntese: o som pronto (o Blob atravessa sem cópia) ou a frase do erro. */
export type SynthReply = { type: 'done'; blob: Blob; duration: number } | { type: 'error'; message: string }

/** Gera um som sintetizado e grava em WAV; `pause` é chamado entre as partes do WAV (na thread da página). */
export async function synthesizeWav(id: SynthId, pause?: () => Promise<void>): Promise<LibraryAudio> {
  const audio = SYNTHS[id]()
  const blob = await encodeWavInParts(audio.channels, audio.rate, { pause })
  return { blob, duration: audio.channels[0].length / audio.rate }
}

/** O que o worker responde a um pedido (nunca rejeita: erro vira resposta). */
export async function answerSynthRequest(request: SynthRequest): Promise<SynthReply> {
  try {
    if (!isSynthId(request?.id)) throw new Error(`som sintetizado desconhecido: ${String(request?.id)}`)
    const { blob, duration } = await synthesizeWav(request.id)
    return { type: 'done', blob, duration }
  } catch (err) {
    return { type: 'error', message: err instanceof Error ? err.message : String(err) }
  }
}
