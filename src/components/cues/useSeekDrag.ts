import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { createChannelTiming } from '../../audio/types'
import { canStartSeek, seekFraction, seekTarget } from './seekDrag'

/** O que a barra mostra durante o arraste: onde vai cair (fração da barra) e o tempo desde o Trim In (s). */
export interface SeekPreview {
  fraction: number
  elapsed: number
}

interface Drag {
  pointerId: number
  left: number
  width: number
  fraction: number
}

/**
 * Arrastar na barra da faixa que está tocando: o marcador mostra o destino e a música só pula ao soltar,
 * uma vez. Clique simples é um arraste sem movimento. Esc (sem Shift), toque cancelado ou a faixa sair
 * desistem sem pular; Shift+Esc segue para o PARAR TUDO. No ao vivo, só começa com Alt (como o clique).
 */
export function useSeekDrag(channelId: string, live: boolean) {
  const timing = useMemo(() => createChannelTiming(), [])
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<SeekPreview | null>(null)

  // A faixa mudou ou saiu (parou, acabou): o arraste em andamento acaba sem pular.
  useEffect(
    () => () => {
      drag.current = null
    },
    [channelId],
  )

  const show = (fraction: number): void => setPreview({ fraction, elapsed: fraction * timing.length })

  const finish = (target: number | null): void => {
    drag.current = null
    setPreview(null)
    if (target !== null) AudioEngine.get().seekChannel(channelId, target)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    // Todo aperto que começa na barra termina nela, mesmo sem arraste (ao vivo sem Alt): sem a captura,
    // soltar fora da barra mandaria o clique para a linha, que trocaria a próxima do TOCAR.
    event.currentTarget.setPointerCapture(event.pointerId)
    if (!canStartSeek(live, event.altKey, event.button)) return
    if (!AudioEngine.get().readChannelTiming(channelId, timing) || seekTarget(0, timing) === null) return
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
    const fraction = seekFraction(event.clientX, rect.left, rect.width)
    drag.current = { pointerId: event.pointerId, left: rect.left, width: rect.width, fraction }
    show(fraction)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    current.fraction = seekFraction(event.clientX, current.left, current.width)
    show(current.fraction)
  }

  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    // Relê a faixa: se ela parou no meio do arraste, não há para onde pular.
    finish(AudioEngine.get().readChannelTiming(channelId, timing) ? seekTarget(current.fraction, timing) : null)
  }

  // Toque cancelado ou captura perdida (depois de um pointerup já não há arraste: nada a fazer).
  const cancel = (): void => {
    if (drag.current) finish(null)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || event.shiftKey || !drag.current) return
    event.preventDefault()
    event.stopPropagation()
    finish(null)
  }

  // O pulo já aconteceu no pointerup; o clique só não pode chegar à linha (selecionar, abrir o editor).
  const onClick = (event: MouseEvent<HTMLDivElement>): void => event.stopPropagation()

  return {
    preview,
    bind: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancel, onLostPointerCapture: cancel, onKeyDown, onClick },
  }
}
