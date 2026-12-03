import { useEffect, useMemo } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import type { AssetWaveform } from '../../domain/types'
import { isSilentWaveform } from '../../domain/waveform'
import { ensureBufferWaveform, useBufferWaveforms } from '../../services/bufferWaveforms'
import { prioritizeAnalysis, useLoudnessQueue } from '../../services/loudnessQueue'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'

/** Situação da forma de onda no editor: sem áudio, pronta, ou um aviso enquanto não dá para desenhar. */
export type WaveformStatus =
  | { kind: 'none' }
  | { kind: 'ready'; waveform: AssetWaveform; silent: boolean }
  | { kind: 'waiting'; message: string }

const DRAWING = 'Desenhando a forma de onda…'
const UNREADABLE = 'Forma de onda indisponível: não foi possível ler o áudio'

function useReady(waveform: AssetWaveform | null | undefined): WaveformStatus | null {
  return useMemo<WaveformStatus | null>(
    () => (waveform ? { kind: 'ready', waveform, silent: isSilentWaveform(waveform) } : null),
    [waveform],
  )
}

/**
 * Faixa do roteiro: a forma de onda vem da fila de medição (mesma decodificação do volume) e fica
 * guardada com o áudio. Sem ela, o áudio passa na frente da fila enquanto o editor está aberto.
 */
export function useCueWaveform(assetId: string | null): WaveformStatus {
  const known = useProjectStore((s) => (assetId ? s.assets[assetId] !== undefined : false))
  const waveform = useProjectStore((s) => (assetId ? (s.assets[assetId]?.waveform ?? null) : null))
  const tooLong = useProjectStore((s) => (assetId ? s.assets[assetId]?.loudness?.status === 'tooLong' : false))
  const failed = useLoudnessQueue((s) => (assetId ? s.failed[assetId] === true : false))
  const sounding = usePlaybackStore((s) => s.engine.activeCount > 0)
  const ready = useReady(waveform)
  const pending = known && assetId !== null && !waveform && !tooLong && !failed

  useEffect(() => (pending && assetId ? prioritizeAnalysis(assetId) : undefined), [pending, assetId])

  if (!assetId || !known) return { kind: 'none' }
  if (ready) return ready
  if (tooLong) return { kind: 'waiting', message: 'Forma de onda indisponível: arquivo longo demais ou sem duração conhecida' }
  if (failed) return { kind: 'waiting', message: UNREADABLE }
  // A fila só trabalha em silêncio (nunca atrapalha o que está tocando).
  return { kind: 'waiting', message: sounding ? 'A forma de onda aparece quando o som parar' : DRAWING }
}

/**
 * Efeito: a forma de onda sai do AudioBuffer que o motor já decodificou para o pad (cache na
 * memória). Se o áudio também é de uma faixa e já tem a forma de onda guardada, usa essa.
 */
export function usePadWaveform(assetId: string | null): WaveformStatus {
  const engine = AudioEngine.get()
  const stored = useProjectStore((s) => (assetId ? (s.assets[assetId]?.waveform ?? null) : null))
  const computed = useBufferWaveforms((s) => (assetId ? s.byAsset[assetId] : undefined))
  // Relidos a cada aviso do motor (a decodificação termina ou falha → aviso novo).
  const buffer = usePlaybackStore(() => (assetId ? (engine.registry.getBuffer(assetId) ?? null) : null))
  const failed = usePlaybackStore(() => (assetId ? engine.registry.hasDecodeFailed(assetId) : false))
  const active = usePlaybackStore((s) => s.engine.ready)
  const ready = useReady(stored ?? computed)

  useEffect(() => {
    if (assetId && buffer && !stored && !computed) void ensureBufferWaveform(assetId, buffer)
  }, [assetId, buffer, stored, computed])

  if (!assetId) return { kind: 'none' }
  if (ready) return ready
  if (buffer) return { kind: 'waiting', message: DRAWING }
  if (failed) return { kind: 'waiting', message: UNREADABLE }
  if (!active) return { kind: 'waiting', message: 'A forma de onda aparece depois de ativar o áudio' }
  return { kind: 'waiting', message: 'Carregando o áudio do efeito…' }
}
