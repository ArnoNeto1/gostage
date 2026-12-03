import type { MicPermission } from '../../audio/outputDevices'
import type { InputChannelState, InputDevice } from '../../audio/types'

// Regras da escolha de aparelho na janela da entrada (nova entrada e "Trocar aparelho"), sem React.

export interface DeviceOption {
  deviceId: string
  text: string
  disabled: boolean
}

/**
 * Opções do seletor: os aparelhos presentes e, na troca, o aparelho do canal que sumiu, como
 * "(desconectado)" e desabilitado. Ele fica à vista para o operador saber o que trocar, mas não é
 * escolha: abrir um id ausente deixaria o canal em erro.
 */
export function deviceOptions(devices: readonly InputDevice[], channel: InputChannelState | null): DeviceOption[] {
  const present = devices.map((d) => ({
    deviceId: d.deviceId,
    text: d.named ? d.label : `${d.label} (nome provisório)`,
    disabled: false,
  }))
  if (!channel || channel.deviceId === '' || devices.some((d) => d.deviceId === channel.deviceId)) return present
  const gone = { deviceId: channel.deviceId, text: `${channel.deviceLabel || 'Aparelho anterior'} (desconectado)`, disabled: true }
  return [gone, ...present]
}

/** O aparelho escolhido, sempre presente: o pedido se estiver na lista; senão, o primeiro presente ('' sem nenhum). */
export function pickDevice(devices: readonly InputDevice[], wanted: string): string {
  return devices.some((d) => d.deviceId === wanted) ? wanted : (devices[0]?.deviceId ?? '')
}

/** O que a janela mostra no lugar da lista: procurando, permissão negada, nenhum aparelho ou a lista (null). */
export type DeviceListNote = 'searching' | 'denied' | 'empty' | null

export function deviceListNote(state: {
  /** Aparelhos presentes na lista. */
  present: number
  labelsAvailable: boolean
  /** Pedindo a permissão de microfone agora. */
  revealing: boolean
  /** Resposta do último pedido nesta janela (null se ainda não pediu). */
  permission: MicPermission | null
}): DeviceListNote {
  if (state.revealing) return 'searching'
  if (state.present > 0) return null
  // Sem a permissão o navegador esconde os aparelhos: a lista vazia não quer dizer que não há nenhum.
  if (state.permission === 'denied' && !state.labelsAvailable) return 'denied'
  return 'empty'
}
