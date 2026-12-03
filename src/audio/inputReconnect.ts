import { diffInputDevices, matchChannelDevice } from './inputDevices'
import type { InputChannelConfig, InputConnection, InputDevice } from './types'

/** O que a decisão precisa de cada canal: a configuração guardada e se ele está desconectado. */
export type ReconnectChannel = InputChannelConfig & { connection: InputConnection }

export type ChannelAction =
  /** O mesmo id está na lista de novo: reabre mantendo volume e Cortar. */
  | { kind: 'reopen'; id: string }
  /** Voltou só pelo nome (id novo): liga ao id novo e volta cortado. */
  | { kind: 'rebind'; id: string; deviceId: string; groupId: string }
  /** O aparelho sumiu da lista. */
  | { kind: 'missing'; id: string }

/**
 * Acha o aparelho de cada canal. `claimed` (só para a busca pelo nome) são os ids usados por canais
 * que vêm de OUTRO aparelho; o canal 0 e o 1 de um mesmo aparelho não se excluem. Chave ausente = sem aparelho.
 */
export function matchAllChannels(
  channels: readonly InputChannelConfig[],
  devices: readonly InputDevice[],
): Map<string, { deviceId: string; by: 'id' | 'name' }> {
  const out = new Map<string, { deviceId: string; by: 'id' | 'name' }>()
  for (const ch of channels) {
    const claimed = new Set(channels.filter((o) => o.deviceId !== ch.deviceId).map((o) => o.deviceId))
    const m = matchChannelDevice(ch, devices, claimed)
    if (m) out.set(ch.id, m)
  }
  return out
}

/**
 * Decide, a cada mudança na lista de aparelhos, o que fazer com cada canal e quais aparelhos
 * são novos e ninguém usa (só aviso: nada abre sozinho).
 */
export function planDeviceChange(
  channels: readonly ReconnectChannel[],
  before: readonly InputDevice[],
  after: readonly InputDevice[],
): { actions: ChannelAction[]; available: InputDevice[] } {
  const matches = matchAllChannels(channels, after)
  const actions: ChannelAction[] = []
  const taken = new Set(channels.map((c) => c.deviceId))
  for (const ch of channels) {
    const m = matches.get(ch.id)
    if (!m) {
      if (ch.connection !== 'desconectado') actions.push({ kind: 'missing', id: ch.id })
    } else if (m.by === 'id') {
      if (ch.connection === 'desconectado') actions.push({ kind: 'reopen', id: ch.id })
    } else {
      const device = after.find((d) => d.deviceId === m.deviceId)
      taken.add(m.deviceId)
      actions.push({ kind: 'rebind', id: ch.id, deviceId: m.deviceId, groupId: device?.groupId ?? '' })
    }
  }
  const available = diffInputDevices(before, after).added.filter((d) => d.deviceId !== '' && !taken.has(d.deviceId))
  return { actions, available }
}
