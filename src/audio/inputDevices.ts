import { INPUT_MAX_CHANNELS, INPUT_NAME_MAX, INPUT_VOLUME_MAX } from './constants'
import type { InputChannelConfig, InputDevice } from './types'

/** Entrada crua: sem eco, ruído e ganho automáticos (mexem na voz e no instrumento) e o aparelho exato. */
export function inputConstraints(deviceId: string): MediaTrackConstraints {
  return {
    deviceId: { exact: deviceId },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  }
}

/** Entradas reais. 'default' e 'communications' são cópias de aparelhos reais e ficam de fora. */
export async function listInputDevices(
  media: Pick<MediaDevices, 'enumerateDevices'> | undefined = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined,
): Promise<{ devices: InputDevice[]; labelsAvailable: boolean }> {
  if (!media?.enumerateDevices) return { devices: [], labelsAvailable: false }
  const inputs = (await media.enumerateDevices()).filter(
    (d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications',
  )
  const labelsAvailable = inputs.some((d) => d.label !== '')
  const devices = inputs.map((d, i) => ({
    deviceId: d.deviceId,
    label: d.label || `Entrada ${i + 1}`,
    groupId: typeof d.groupId === 'string' ? d.groupId : '',
  }))
  return { devices, labelsAvailable }
}

/**
 * Acha o aparelho de um canal: pelo id; se o id mudou (o navegador renova ids), pelo nome, mas só
 * quando um único aparelho tem o nome (dois iguais não dá para distinguir). `claimed` = ids já
 * tomados por outros canais.
 */
export function matchChannelDevice(
  channel: InputChannelConfig,
  devices: readonly InputDevice[],
  claimed: ReadonlySet<string>,
): { deviceId: string; by: 'id' | 'name' } | null {
  const byId = devices.find((d) => d.deviceId === channel.deviceId)
  if (byId) return claimed.has(byId.deviceId) ? null : { deviceId: byId.deviceId, by: 'id' }
  if (channel.deviceLabel === '') return null
  const named = devices.filter((d) => d.label === channel.deviceLabel)
  if (named.length !== 1 || claimed.has(named[0].deviceId)) return null
  return { deviceId: named[0].deviceId, by: 'name' }
}

/** O que mudou entre duas listas de aparelhos (pelo id). */
export function diffInputDevices(
  before: readonly InputDevice[],
  after: readonly InputDevice[],
): { added: InputDevice[]; removed: InputDevice[] } {
  const beforeIds = new Set(before.map((d) => d.deviceId))
  const afterIds = new Set(after.map((d) => d.deviceId))
  return {
    added: after.filter((d) => !beforeIds.has(d.deviceId)),
    removed: before.filter((d) => !afterIds.has(d.deviceId)),
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Lê os canais guardados com tolerância: descarta lixo, limita valores e garante ids únicos. */
export function sanitizeInputChannels(raw: unknown): InputChannelConfig[] {
  if (!Array.isArray(raw)) return []
  const out: InputChannelConfig[] = []
  const ids = new Set<string>()
  for (const item of raw) {
    if (out.length >= INPUT_MAX_CHANNELS) break
    if (!isRecord(item) || typeof item.id !== 'string' || item.id === '' || ids.has(item.id)) continue
    ids.add(item.id)
    const volume = typeof item.volume === 'number' && Number.isFinite(item.volume) ? item.volume : 1
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, INPUT_NAME_MAX).trim() : ''
    out.push({
      id: item.id,
      deviceId: typeof item.deviceId === 'string' ? item.deviceId : '',
      groupId: typeof item.groupId === 'string' ? item.groupId : '',
      deviceLabel: typeof item.deviceLabel === 'string' ? item.deviceLabel : '',
      channel: item.channel === 1 ? 1 : 0,
      name: name || `Entrada ${out.length + 1}`,
      volume: Math.min(INPUT_VOLUME_MAX, Math.max(0, volume)),
    })
  }
  return out
}

/** Motivo, em português, de o aparelho não abrir. */
export function describeInputError(err: unknown): string {
  const name = isRecord(err) || err instanceof Error ? (err as { name?: unknown }).name : undefined
  switch (name) {
    case 'NotAllowedError':
      return 'a permissão de microfone foi negada'
    case 'NotReadableError':
      return 'o aparelho está em uso por outro programa'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'o aparelho não foi encontrado'
    default:
      return 'não deu para abrir o aparelho'
  }
}
