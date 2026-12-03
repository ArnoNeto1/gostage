import { AudioEngine } from '../audio/AudioEngine'
import { getKv, setKv } from '../persistence/db'
import { requestPersistentStorage } from '../persistence/storage'
import { useUiStore } from '../store/uiStore'
import { wakeLock } from './wakeLock'

/** Preferências desta máquina (saída de áudio), carregadas antes da ativação do motor. */
export async function loadMachinePreferences(): Promise<void> {
  const outputId = await getKv('outputDeviceId')
  if (typeof outputId === 'string' && outputId) await AudioEngine.get().setOutput(outputId)
}

/**
 * Primeiro clique do operador: liga o motor (exige gesto do usuário), mantém a tela acesa
 * e pede armazenamento persistente para o navegador não apagar o evento.
 */
export async function activateAudio(): Promise<void> {
  await AudioEngine.get().activate()
  void wakeLock.enable()
  void requestPersistentStorage().then((status) => useUiStore.getState().setStorage(status))
}

/** Troca a saída de áudio e lembra a escolha nesta máquina. */
export async function selectOutput(deviceId: string): Promise<boolean> {
  const applied = await AudioEngine.get().setOutput(deviceId)
  await setKv('outputDeviceId', deviceId)
  return applied
}
