import { useMemo, type RefObject } from 'react'
import { AudioEngine } from '../audio/AudioEngine'
import { createChannelTiming } from '../audio/types'
import { countdownTone, formatCountdown } from '../lib/countdown'
import { formatDuration } from '../lib/time'
import { useFrame } from './useFrame'

export interface TimelineRefs {
  countdown?: RefObject<HTMLElement | null>
  fill?: RefObject<HTMLElement | null>
  elapsed?: RefObject<HTMLElement | null>
}

/**
 * Contador regressivo (com cor por faixa), barra de progresso e tempo decorrido de um canal,
 * escritos direto no DOM a cada frame — sem re-render do React.
 */
export function useChannelTimeline(channelId: string | null, loop: boolean, refs: TimelineRefs): void {
  const timing = useMemo(() => createChannelTiming(), [])
  useFrame(() => {
    if (channelId === null || !AudioEngine.get().readChannelTiming(channelId, timing)) return
    const countdown = refs.countdown?.current
    if (countdown) {
      const text = formatCountdown(timing.remaining)
      if (countdown.textContent !== text) countdown.textContent = text
      const tone = countdownTone(timing.remaining, loop)
      if (countdown.dataset.tone !== tone) countdown.dataset.tone = tone
    }
    const fill = refs.fill?.current
    if (fill) {
      const progress = Number.isFinite(timing.length) && timing.length > 0 ? Math.min(1, timing.elapsed / timing.length) : 0
      fill.style.transform = `scaleX(${progress})`
    }
    const elapsed = refs.elapsed?.current
    if (elapsed) {
      const text = formatDuration(timing.elapsed)
      if (elapsed.textContent !== text) elapsed.textContent = text
    }
  })
}
