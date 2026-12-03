import type { InputMixerState } from './types'

/** O que a regra lê do motor (o AudioEngine serve). */
export interface LiveSoundSource {
  getActiveCount(): number
  readonly inputs: { readonly snapshot: InputMixerState }
}

/** Alguma entrada aberta: ligada ao aparelho e sem o Cortar (o microfone soa nas caixas). */
export function hasOpenInput(inputs: InputMixerState): boolean {
  return inputs.channels.some((c) => c.connection === 'ok' && !c.cut)
}

/**
 * Há som ao vivo: faixa, efeito ou prévia tocando (`getActiveCount`) ou uma entrada aberta. Vale para
 * os avisos de saída (fechar ou recarregar com o microfone aberto pede confirmação) e para as tarefas
 * que esperam o silêncio (cópia automática, análise de volume). O contador "tocando" do cabeçalho e
 * a separação de voz seguem só com `getActiveCount`.
 */
export function isSoundLive(engine: LiveSoundSource): boolean {
  return engine.getActiveCount() > 0 || hasOpenInput(engine.inputs.snapshot)
}
