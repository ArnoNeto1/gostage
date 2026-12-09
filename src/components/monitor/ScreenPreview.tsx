import { useEffect, useRef } from 'react'
import { useProjectorStore } from '../../store/projectorStore'

/** Espelho do telão (160×90) no topo do Tocando agora: mostra o mesmo que a janela do telão. */
export function ScreenPreview() {
  const preview = useProjectorStore((s) => s.preview)
  const blank = useProjectorStore((s) => s.blank)
  const videoRef = useRef<HTMLVideoElement>(null)
  const stream = preview.kind === 'stream' ? preview.stream : null

  useEffect(() => {
    const video = videoRef.current
    if (!video || !stream) return
    video.srcObject = stream
    video.play().catch(() => undefined)
    return () => {
      video.pause()
      video.srcObject = null
    }
  }, [stream])

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
      <div className="relative h-[90px] w-[160px] shrink-0 overflow-hidden rounded-md border border-line-strong bg-black">
        {preview.kind === 'image' && <img src={preview.url} alt="" className="h-full w-full object-contain" />}
        {preview.kind === 'stream' && <video ref={videoRef} muted autoPlay playsInline className="h-full w-full object-contain" />}
        {blank && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/80 font-display text-sm font-semibold text-warn">
            Apagado
          </span>
        )}
      </div>
      <span className="font-display text-lg font-semibold text-dim">No telão</span>
    </div>
  )
}
