import { isDesktopApp } from '../app/desktopBridge'
import { AudioEngine } from '../audio/AudioEngine'
import { sanitizePreviewDevice, sanitizePreviewVolume } from '../audio/decisions'
import { listOutputDevices, requestDeviceLabels } from '../audio/outputDevices'
import { getKv, setKv } from '../persistence/db'
import { requestPersistentStorage } from '../persistence/storage'
import { useUiStore } from '../store/uiStore'
import { useVoiceStore } from '../store/voiceStore'
import { loadInputChannels } from './inputPreferences'
import { loadKeymap } from './keymapPreferences'
import { loadVoiceDuck } from './voiceDuckPreferences'
import { wakeLock } from './wakeLock'

/**
 * Preferências desta máquina (passador de slides, teclas de atalho, saída de áudio, fone da prévia, mesa de
 * entradas, abaixar com a voz), carregadas antes da ativação do motor.
 */
export async function loadMachinePreferences(): Promise<void> {
  // Só `true` liga: valor ausente ou estranho no banco = desligado.
  useUiStore.getState().setPresenterRemote((await getKv('presenterRemote')) === true)
  await loadKeymap()
  const engine = AudioEngine.get()
  const outputId = await getKv('outputDeviceId')
  const outputLabel = await getKv('outputDeviceLabel')
  if (typeof outputId === 'string' && outputId) await engine.outputs.select(outputId, typeof outputLabel === 'string' ? outputLabel : '')
  // Fone da prévia: dado antigo ou estranho volta ao padrão (mesmas caixas do evento, volume 100%).
  engine.preview.setVolume(sanitizePreviewVolume(await getKv('previewVolume')))
  const previewLabel = await getKv('previewDeviceLabel')
  engine.preview.setDevice(sanitizePreviewDevice(await getKv('previewDeviceId')), typeof previewLabel === 'string' ? previewLabel : '')
  // Mesa de entradas: só guarda a configuração; os aparelhos abrem na ativação do áudio.
  await loadInputChannels()
  // Abaixar com a voz: falha na leitura não atrapalha o resto (fica tudo desligado).
  try {
    const loaded = await loadVoiceDuck()
    // O que a tela já mudou antes da leitura terminar vale mais que o guardado.
    useVoiceStore.setState((s) => ({ configs: { ...loaded, ...s.configs } }))
  } catch (err) {
    console.error('[GoStage] falha ao ler o abaixar com a voz', err)
  }
}

/** Teto da espera pela permissão de microfone na ativação (o app de Windows concede na hora). */
const PERMISSION_WAIT_MS = 1500

/**
 * App de Windows: sem os nomes das saídas, o "Padrão do sistema" não fixa o aparelho real e segue a
 * troca do Windows (um microfone USB plugado levaria as músicas). Antes de ligar o motor, pede a
 * permissão de microfone (o app concede sem perguntar) e fecha o microfone na hora. Espera no máximo
 * 1,5 s; com ou sem a permissão, a ativação segue (a trilha que chegar depois também para na hora).
 * No navegador nada muda.
 */
async function revealOutputNames(): Promise<void> {
  if (!isDesktopApp()) return
  try {
    if ((await listOutputDevices()).labelsAvailable) return
  } catch {
    return // sem a lista, segue como antes
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const ceiling = new Promise<void>((resolve) => (timer = setTimeout(resolve, PERMISSION_WAIT_MS)))
  await Promise.race([requestDeviceLabels(), ceiling])
  clearTimeout(timer)
}

/**
 * Primeiro clique do operador: liga o motor (exige gesto do usuário), mantém a tela acesa
 * e pede armazenamento persistente para o navegador não apagar o evento.
 */
export async function activateAudio(): Promise<void> {
  await revealOutputNames()
  await AudioEngine.get().activate()
  void wakeLock.enable()
  void requestPersistentStorage().then((status) => useUiStore.getState().setStorage(status))
}

/** Troca a saída de áudio e lembra a escolha nesta máquina. */
export async function selectOutput(deviceId: string): Promise<boolean> {
  const { outputs } = AudioEngine.get()
  // O nome vai junto do id: se o aparelho estiver desligado na próxima vez, o aviso ainda diz qual era.
  const label = outputs.knownLabel(deviceId)
  const applied = await outputs.select(deviceId, label)
  await setKv('outputDeviceId', deviceId)
  await setKv('outputDeviceLabel', label)
  return applied
}

/** Escolhe o fone da prévia ('' = mesmas caixas do evento) e lembra a escolha nesta máquina. */
export async function selectPreviewOutput(deviceId: string): Promise<void> {
  const id = sanitizePreviewDevice(deviceId)
  const { preview } = AudioEngine.get()
  const label = preview.knownLabel(id)
  preview.setDevice(id, label)
  await setKv('previewDeviceId', id)
  await setKv('previewDeviceLabel', label)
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
