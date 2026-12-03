import { AudioEngine } from '../audio/AudioEngine'
import { sanitizePreviewDevice, sanitizePreviewVolume } from '../audio/decisions'
import { getKv, setKv } from '../persistence/db'
import { requestPersistentStorage } from '../persistence/storage'
import { useUiStore } from '../store/uiStore'
import { loadInputChannels } from './inputPreferences'
import { wakeLock } from './wakeLock'

/**
 * Preferências desta máquina (passador de slides, saída de áudio, fone da prévia, mesa de entradas), carregadas
 * antes da ativação do motor.
 */
export async function loadMachinePreferences(): Promise<void> {
  // Só `true` liga: valor ausente ou estranho no banco = desligado.
  useUiStore.getState().setPresenterRemote((await getKv('presenterRemote')) === true)
  const engine = AudioEngine.get()
  const outputId = await getKv('outputDeviceId')
  if (typeof outputId === 'string' && outputId) await engine.outputs.select(outputId)
  // Fone da prévia: dado antigo ou estranho volta ao padrão (mesmas caixas do evento, volume 100%).
  engine.preview.setVolume(sanitizePreviewVolume(await getKv('previewVolume')))
  engine.preview.setDevice(sanitizePreviewDevice(await getKv('previewDeviceId')))
  // Mesa de entradas: só guarda a configuração; os aparelhos abrem na ativação do áudio.
  await loadInputChannels()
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
  const applied = await AudioEngine.get().outputs.select(deviceId)
  await setKv('outputDeviceId', deviceId)
  return applied
}

/** Escolhe o fone da prévia ('' = mesmas caixas do evento) e lembra a escolha nesta máquina. */
export async function selectPreviewOutput(deviceId: string): Promise<void> {
  const id = sanitizePreviewDevice(deviceId)
  AudioEngine.get().preview.setDevice(id)
  await setKv('previewDeviceId', id)
}

/** Volume da prévia no fone (0–1): vale na hora e fica lembrado nesta máquina. */
export async function setPreviewVolume(volume: number): Promise<void> {
  const value = sanitizePreviewVolume(volume)
  AudioEngine.get().preview.setVolume(value)
  await setKv('previewVolume', value)
}

/** Liga ou desliga o passador de slides (vale na hora) e lembra a escolha nesta máquina. */
export async function setPresenterRemote(on: boolean): Promise<void> {
  useUiStore.getState().setPresenterRemote(on)
  await setKv('presenterRemote', on)
}
