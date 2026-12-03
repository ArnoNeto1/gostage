import { AudioEngine } from '../audio/AudioEngine'
import { useUiStore } from '../store/uiStore'

const isEdit = (): boolean => useUiStore.getState().mode === 'edit'

/** Nova entrada (só no modo edição). Devolve o id, ou null se não pôde (modo ao vivo ou limite de 8). */
export function addInputChannel(input: { deviceId: string; channel: 0 | 1; name: string }): string | null {
  if (!isEdit()) return null
  const id = AudioEngine.get().inputs.addChannel(input)
  if (id === null) useUiStore.getState().pushToast('warning', 'No máximo 8 entradas.')
  return id
}

/** Renomeia a entrada (só no modo edição). */
export function renameInputChannel(id: string, name: string): void {
  if (isEdit()) AudioEngine.get().inputs.renameChannel(id, name)
}

/** Remove a entrada (só no modo edição). */
export function removeInputChannel(id: string): void {
  if (isEdit()) AudioEngine.get().inputs.removeChannel(id)
}

/**
 * Troca o aparelho (ou o canal) da entrada. Ao vivo, só se ela estiver desconectada ou com erro;
 * "Tentar de novo" usa o mesmo aparelho e canal.
 */
export function swapInputDevice(id: string, deviceId: string, channel: 0 | 1): boolean {
  const inputs = AudioEngine.get().inputs
  if (!isEdit()) {
    const connection = inputs.snapshot.channels.find((c) => c.id === id)?.connection
    if (connection !== 'desconectado' && connection !== 'erro') return false
  }
  inputs.swapDevice(id, deviceId, channel)
  return true
}

/** Volume, Cortar e Cortar todas valem nos dois modos. */
export function setInputVolume(id: string, volume: number): void {
  AudioEngine.get().inputs.setVolume(id, volume)
}

export function setInputCut(id: string, cut: boolean): void {
  AudioEngine.get().inputs.setCut(id, cut)
}

export function cutAllInputs(): void {
  AudioEngine.get().inputs.cutAll()
}
