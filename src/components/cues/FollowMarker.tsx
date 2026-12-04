import { useMemo } from 'react'
import { useSmartFollow } from '../../app/smartFollowSync'
import { AudioEngine } from '../../audio/AudioEngine'
import { createChannelTiming } from '../../audio/types'

const LABEL = 'A troca começa aqui'

/**
 * Traço na barra da faixa que toca: onde a troca inteligente começa (`exitAt`). Só com plano de troca
 * (`beat`, `cut` ou `phrase`) e duração conhecida. Não se mexe por frame: o plano só muda em eventos.
 */
export function FollowMarker({ channelId }: { channelId: string }) {
  const plan = useSmartFollow((s) => s.plans[channelId])
  const fraction = useMemo(() => {
    if (!plan) return null
    const timing = createChannelTiming()
    if (!AudioEngine.get().readChannelTiming(channelId, timing)) return null
    const length = timing.regionEnd - timing.regionStart
    if (!Number.isFinite(length) || length <= 0) return null
    const at = (plan.exitAt - timing.regionStart) / length
    return at >= 0 && at <= 1 ? at : null
  }, [plan, channelId])
  if (fraction === null) return null
  return (
    <div
      title={LABEL}
      aria-label={LABEL}
      role="img"
      className="pointer-events-none absolute top-1.5 bottom-1.5 -ml-px w-0.5 bg-ink"
      style={{ left: `${fraction * 100}%` }}
    />
  )
}
