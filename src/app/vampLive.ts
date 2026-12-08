import { isPreviewId } from '../audio/decisions'
import type { ChannelInfo, ChannelStatus, VampState } from '../audio/types'
import type { Cue } from '../domain/types'

// Repetir trecho no ao vivo (funções puras, testadas em tests/vampLive.test.ts): quem o TOCAR tira da repetição
// (controller.go) e o estado que o botão mostra. Os dois olham os mesmos canais: os do roteiro que se ouvem, sem a
// prévia do editor ("Ouvir a volta" também repete o trecho). Uma faixa pausada (pelo operador ou pelo Abaixar) ou
// muda pelo Abaixar não se ouve e não segura o TOCAR: ele faz o que faria sem ela, e ela segue como está.

/** Estados em que a faixa soa (ou vai soar já). Pausada, não. */
const SOUNDING: ReadonlySet<ChannelStatus> = new Set<ChannelStatus>(['loading', 'playing', 'fading'])

/** Conta para o TOCAR: faixa do roteiro que se ouve. Muda ou pausada pelo Abaixar (já na descida), não; no fundo, sim. */
const counts = (ch: ChannelInfo): boolean =>
  SOUNDING.has(ch.status) && ch.lowered !== 'mudo' && ch.lowered !== 'pausa' && !isPreviewId(ch.cueId)

/** O canal mais recente que repete um trecho e se ouve (a prévia do editor fica de fora), ou `null`. */
export function latestRepeating(channels: readonly ChannelInfo[]): ChannelInfo | null {
  let latest: ChannelInfo | null = null
  for (const ch of channels) {
    if (ch.vamp !== 'repeating' || !counts(ch)) continue
    if (!latest || ch.startedAt >= latest.startedAt) latest = ch
  }
  return latest
}

/**
 * O que o TOCAR mostra: 'repeating' com alguma faixa repetindo que se ouve (o próximo TOCAR sai da repetição); senão
 * 'exiting' com alguma saindo (o próximo TOCAR já toca a próxima); senão 'off'. A mesma regra do `latestRepeating`:
 * o botão nunca mostra uma coisa e faz outra.
 */
export function liveVampState(channels: readonly ChannelInfo[]): VampState {
  if (latestRepeating(channels)) return 'repeating'
  return channels.some((ch) => ch.vamp === 'exiting' && counts(ch)) ? 'exiting' : 'off'
}

/**
 * Os canais que o TOCAR da aba aberta enxerga: os das faixas da lista dela. O Repetir trecho de outra lista segue
 * valendo (o TOCAR não o tira da repetição). Faixa que saiu do evento conta para qualquer aba (senão ninguém a tiraria).
 */
export function channelsOfList(
  channels: readonly ChannelInfo[],
  cues: readonly Pick<Cue, 'id' | 'listId'>[],
  listId: string,
): ChannelInfo[] {
  const listOf = new Map(cues.map((c) => [c.id, c.listId]))
  return channels.filter((ch) => (listOf.get(ch.cueId) ?? listId) === listId)
}
