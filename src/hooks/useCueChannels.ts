import { useMemo } from 'react'
import type { ChannelInfo } from '../audio/types'
import { usePlaybackStore } from '../store/playbackStore'

const EMPTY: ChannelInfo[] = []

/** O que faz a linha re-renderizar: tudo que ela mostra do canal (inclusive o Abaixar, que não muda o `status`). */
export function cueChannelsSignature(channels: readonly ChannelInfo[], cueId: string): string {
  let sig = ''
  for (const ch of channels) {
    if (ch.cueId === cueId) {
      sig += `${ch.id}:${ch.status}:${ch.loop ? 1 : 0}:${ch.vamp}:${ch.lowered ?? '-'}:${ch.volume.toFixed(2)};`
    }
  }
  return sig
}

/**
 * Canais ativos de uma cue. Só re-renderiza quando ESTES canais mudam
 * (a assinatura é uma string), não a cada snapshot do motor.
 */
export function useCueChannels(cueId: string): ChannelInfo[] {
  const signature = usePlaybackStore((s) => cueChannelsSignature(s.engine.channels, cueId))
  return useMemo(
    () => (signature ? usePlaybackStore.getState().engine.channels.filter((ch) => ch.cueId === cueId) : EMPTY),
    [signature, cueId],
  )
}
