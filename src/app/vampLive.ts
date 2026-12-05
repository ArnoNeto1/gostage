import { isPreviewId } from '../audio/decisions'
import type { ChannelInfo, ChannelStatus, VampState } from '../audio/types'

// Repetir trecho no ao vivo (funções puras, testadas em tests/vampLive.test.ts): quem o TOCAR tira da repetição
// (controller.go) e o estado que o botão mostra. Os dois olham os mesmos canais: os do roteiro ainda ativos, sem a
// prévia do editor ("Ouvir a volta" também repete o trecho).

const ACTIVE: ReadonlySet<ChannelStatus> = new Set<ChannelStatus>(['loading', 'playing', 'paused', 'fading'])

const counts = (ch: ChannelInfo): boolean => ACTIVE.has(ch.status) && !isPreviewId(ch.cueId)

/** O canal ativo mais recente que repete um trecho (a prévia do editor fica de fora), ou `null`. */
export function latestRepeating(channels: readonly ChannelInfo[]): ChannelInfo | null {
  let latest: ChannelInfo | null = null
  for (const ch of channels) {
    if (ch.vamp !== 'repeating' || !counts(ch)) continue
    if (!latest || ch.startedAt >= latest.startedAt) latest = ch
  }
  return latest
}

/**
 * O que o TOCAR mostra: 'repeating' com alguma faixa repetindo (o próximo TOCAR sai da repetição); senão
 * 'exiting' com alguma saindo no fim do trecho (o próximo TOCAR já toca a próxima); senão 'off'.
 */
export function liveVampState(channels: readonly ChannelInfo[]): VampState {
  if (latestRepeating(channels)) return 'repeating'
  return channels.some((ch) => ch.vamp === 'exiting' && counts(ch)) ? 'exiting' : 'off'
}
