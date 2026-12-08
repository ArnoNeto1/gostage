import { AudioEngine } from '../audio/AudioEngine'
import { useUiStore } from '../store/uiStore'

/** Nova entrada. Devolve o id, ou null se não pôde (limite de 8). */
export function addInputChannel(input: { deviceId: string; channel: 0 | 1; name: string }): string | null {
  const id = AudioEngine.get().inputs.addChannel(input)
  if (id === null) useUiStore.getState().pushToast('warning', 'No máximo 8 entradas.')
  return id
}

/** Renomeia a entrada. */
export function renameInputChannel(id: string, name: string): void {
  AudioEngine.get().inputs.renameChannel(id, name)
}

/** Remove a entrada. */
export function removeInputChannel(id: string): void {
  AudioEngine.get().inputs.removeChannel(id)
}

/** Troca o aparelho (ou o canal) da entrada. "Tentar de novo" usa o mesmo aparelho e canal. */
export function swapInputDevice(id: string, deviceId: string, channel: 0 | 1): void {
  AudioEngine.get().inputs.swapDevice(id, deviceId, channel)
}

export function setInputVolume(id: string, volume: number): void {
  AudioEngine.get().inputs.setVolume(id, volume)
}

export function setInputCut(id: string, cut: boolean): void {
  AudioEngine.get().inputs.setCut(id, cut)
}

export function cutAllInputs(): void {
  AudioEngine.get().inputs.cutAll()
}
