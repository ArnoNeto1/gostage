import { useEffect, useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'

/** Miniatura de uma foto do evento; pega e devolve a URL do registro de mídia. */
export function PhotoThumb({ assetId, className = 'h-12 w-20' }: { assetId: string | null; className?: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!assetId) {
      setUrl(null)
      return
    }
    const registry = AudioEngine.get().registry
    setUrl(registry.acquireUrl(assetId))
    return () => registry.releaseUrl(assetId)
  }, [assetId])
  return url ? (
    <img src={url} alt="" draggable={false} className={`${className} shrink-0 rounded object-cover`} />
  ) : (
    <span aria-hidden className={`${className} shrink-0 rounded bg-base`} />
  )
}
