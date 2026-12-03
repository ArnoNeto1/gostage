import { create } from 'zustand'
import { WaveformBuilder } from '../audio/waveformBuilder'
import type { AssetWaveform } from '../domain/types'

/** Áudio processado de cada vez antes de ceder a vez à interface (quadros: ~3 s em 44,1 kHz). */
const SLICE_FRAMES = 1 << 17

interface BufferWaveformsState {
  /** Forma de onda de cada áudio de efeito já calculada (só na memória). */
  byAsset: Record<string, AssetWaveform>
}

/**
 * Formas de onda dos efeitos, calculadas do AudioBuffer que o motor já decodificou para o pad (o
 * efeito não passa pela fila de medição). Cache na memória por áudio — ids de áudio nunca se repetem,
 * então nunca fica errado —, esvaziado ao trocar de evento.
 */
export const useBufferWaveforms = create<BufferWaveformsState>()(() => ({ byAsset: {} }))

/** Muda a cada troca de evento: cálculo começado no evento anterior é descartado. */
let generation = 0
const running = new Map<string, Promise<void>>()

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Calcula a forma de onda deste áudio (se ainda não há) a partir do AudioBuffer dele, em partes,
 * cedendo a vez à interface entre elas. Chamadas repetidas aproveitam o mesmo cálculo.
 */
export function ensureBufferWaveform(assetId: string, buffer: AudioBuffer): Promise<void> {
  if (useBufferWaveforms.getState().byAsset[assetId]) return Promise.resolve()
  const current = running.get(assetId)
  if (current) return current
  const task = compute(assetId, buffer, generation).finally(() => {
    if (running.get(assetId) === task) running.delete(assetId)
  })
  running.set(assetId, task)
  return task
}

async function compute(assetId: string, buffer: AudioBuffer, startedIn: number): Promise<void> {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
  const builder = new WaveformBuilder(buffer.sampleRate, buffer.numberOfChannels, buffer.length)
  for (let start = 0; start < buffer.length; start += SLICE_FRAMES) {
    if (start > 0) await yieldToUi()
    if (startedIn !== generation) return // evento trocado no meio
    const end = Math.min(buffer.length, start + SLICE_FRAMES)
    builder.push(channels.map((data) => data.subarray(start, end)))
  }
  if (startedIn !== generation) return
  const waveform = builder.result()
  useBufferWaveforms.setState((s) => ({ byAsset: { ...s.byAsset, [assetId]: waveform } }))
}

/** Troca de evento: esquece as formas de onda dos efeitos e descarta os cálculos em andamento. */
export function clearBufferWaveforms(): void {
  generation += 1
  running.clear()
  useBufferWaveforms.setState({ byAsset: {} })
}
