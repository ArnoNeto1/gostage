import { create } from 'zustand'
import type { VoiceDuckConfig } from '../audio/voiceGate'

/**
 * "Abaixar a música quando houver voz": configuração por id de entrada (preferência deste computador,
 * fora do evento) e quem está com voz agora. `voiced` só é trocado quando algum valor muda.
 */
interface VoiceState {
  configs: Record<string, VoiceDuckConfig>
  voiced: Record<string, boolean>
  /** A configuração guardada já foi lida (antes disso, mudanças da tela não vão para o disco). */
  loaded: boolean
}

export const useVoiceStore = create<VoiceState>()(() => ({ configs: {}, voiced: {}, loaded: false }))
