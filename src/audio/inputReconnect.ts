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
  // Um aparelho achado só pelo nome por canais de mais de um aparelho original: não dá para saber de quem é.
  const origins = new Map<string, Set<string>>()
  for (const ch of channels) {
    const m = out.get(ch.id)
    if (m?.by === 'name') origins.set(m.deviceId, (origins.get(m.deviceId) ?? new Set()).add(ch.deviceId))
  }
  for (const ch of channels) {
    const m = out.get(ch.id)
    if (m?.by === 'name' && (origins.get(m.deviceId)?.size ?? 0) > 1) out.delete(ch.id)
  }
  return out
}

/** Decisão por canal (sem os avisos de aparelho novo). Canal sem id guardado fica de fora. */
export function planChannels(channels: readonly ReconnectChannel[], devices: readonly InputDevice[]): ChannelAction[] {
  const matches = matchAllChannels(channels, devices)
  const actions: ChannelAction[] = []
  for (const ch of channels) {
    if (ch.deviceId === '') continue
    const m = matches.get(ch.id)
    if (!m) {
      if (ch.connection !== 'desconectado') actions.push({ kind: 'missing', id: ch.id })
    } else if (m.by === 'id') {
      if (ch.connection === 'desconectado') actions.push({ kind: 'reopen', id: ch.id })
    } else {
      const groupId = devices.find((d) => d.deviceId === m.deviceId)?.groupId ?? ''
      actions.push({ kind: 'rebind', id: ch.id, deviceId: m.deviceId, groupId })
    }
  }
  return actions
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
  const actions = planChannels(channels, after)
  const taken = new Set(channels.map((c) => c.deviceId))
  for (const a of actions) if (a.kind === 'rebind') taken.add(a.deviceId)
  const available = diffInputDevices(before, after).added.filter((d) => d.deviceId !== '' && !taken.has(d.deviceId))
  return { actions, available }
}
