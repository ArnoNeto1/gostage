import { useEffect, useLayoutEffect, useRef } from 'react'

type FrameCallback = (now: number) => void

const callbacks = new Set<FrameCallback>()
let rafId = 0

function loop(now: number): void {
  for (const callback of callbacks) {
    try {
      callback(now)
    } catch (err) {
      console.error('[StageCue] frame', err)
    }
  }
  rafId = callbacks.size > 0 ? requestAnimationFrame(loop) : 0
}

/** Um único requestAnimationFrame para o app inteiro (medidores, contadores, barras de progresso). */
export function subscribeFrame(callback: FrameCallback): () => void {
  callbacks.add(callback)
  if (rafId === 0) rafId = requestAnimationFrame(loop)
  return () => {
    callbacks.delete(callback)
  }
}

/** Roda `callback` a cada frame, escrevendo direto no DOM — sem re-render do React. */
export function useFrame(callback: FrameCallback): void {
  const latest = useRef(callback)
  useLayoutEffect(() => {
    latest.current = callback
  })
  useEffect(() => subscribeFrame((now) => latest.current(now)), [])
}
