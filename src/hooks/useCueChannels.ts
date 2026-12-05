import { useMemo } from 'react'
import type { ChannelInfo } from '../audio/types'
import { usePlaybackStore } from '../store/playbackStore'

const EMPTY: ChannelInfo[] = []

/**
 * Canais ativos de uma cue. Só re-renderiza quando ESTES canais mudam
 * (a assinatura é uma string), não a cada snapshot do motor.
 */
export function useCueChannels(cueId: string): ChannelInfo[] {
  const signature = usePlaybackStore((s) => {
    let sig = ''
    for (const ch of s.engine.channels) {
      if (ch.cueId === cueId) sig += `${ch.id}:${ch.status}:${ch.loop ? 1 : 0}:${ch.vamp}:${ch.volume.toFixed(2)};`
    }
    return sig
  })
  return useMemo(
    () => (signature ? usePlaybackStore.getState().engine.channels.filter((ch) => ch.cueId === cueId) : EMPTY),
    [signature, cueId],
  )
}
