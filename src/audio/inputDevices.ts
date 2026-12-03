import { INPUT_MAX_CHANNELS, INPUT_NAME_MAX, INPUT_VOLUME_MAX } from './constants'
import { MAX_DEVICE_ID_LENGTH } from './decisions'
import type { InputChannelConfig, InputDevice } from './types'

/** Entrada crua: sem eco, ruído e ganho automáticos (mexem na voz e no instrumento) e o aparelho exato. */
export function inputConstraints(deviceId: string): MediaTrackConstraints {
  return {
    deviceId: { exact: deviceId },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    // Pede estéreo se o aparelho tiver: um aparelho alimenta até 2 canais (esquerdo e direito).
    channelCount: { ideal: 2 },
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
  // Antes da permissão de microfone o navegador esconde os ids (deviceId ''): a lista não serve para
  // reconhecer aparelhos. Falha de propósito, e quem chama abre os canais pelo id guardado.
  if (inputs.length > 0 && inputs.every((d) => d.deviceId === '')) throw new Error('ids dos aparelhos ocultos')
  const labelsAvailable = inputs.some((d) => d.label !== '')
  const devices = inputs.filter((d) => d.deviceId !== '').map((d, i) => ({
    deviceId: d.deviceId,
    label: d.label || `Entrada ${i + 1}`,
    named: d.label !== '',
    groupId: typeof d.groupId === 'string' ? d.groupId : '',
  }))
  return { devices, labelsAvailable }
}

/**
 * Acha o aparelho de um canal: pelo id, que vence sempre (o canal 0 e o 1 de um mesmo aparelho
 * dividem o id; por isso o chamador não deve pôr em `claimed` os canais do mesmo aparelho original).
 * Se o id mudou (o navegador renova ids), pelo nome: só aparelhos com nome de verdade e que
 * nenhum outro canal usa (`claimed`), e só se sobrar exatamente um (dois iguais não dá para distinguir).
 */
export function matchChannelDevice(
  channel: InputChannelConfig,
  devices: readonly InputDevice[],
  claimed: ReadonlySet<string>,
): { deviceId: string; by: 'id' | 'name' } | null {
  const byId = devices.find((d) => d.deviceId === channel.deviceId)
  if (byId) return { deviceId: byId.deviceId, by: 'id' }
  if (channel.deviceLabel === '') return null
  const named = devices.filter((d) => d.named && d.label === channel.deviceLabel && !claimed.has(d.deviceId))
  return named.length === 1 ? { deviceId: named[0].deviceId, by: 'name' } : null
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

/** Id ou nome de aparelho guardado: texto de até 256 letras (como o fone da prévia); fora disso, ''. */
const storedText = (v: unknown): string => (typeof v === 'string' && v.length <= MAX_DEVICE_ID_LENGTH ? v : '')

/** Lê os canais guardados com tolerância: descarta lixo, limita valores e garante ids únicos. */
export function sanitizeInputChannels(raw: unknown): InputChannelConfig[] {
  if (!Array.isArray(raw)) return []
  const out: InputChannelConfig[] = []
  const ids = new Set<string>()
  for (const item of raw) {
    if (out.length >= INPUT_MAX_CHANNELS) break
    if (!isRecord(item)) continue
    const id = storedText(item.id)
    if (id === '' || ids.has(id)) continue
    ids.add(id)
    const volume = typeof item.volume === 'number' && Number.isFinite(item.volume) ? item.volume : 1
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, INPUT_NAME_MAX).trim() : ''
    out.push({
      id,
      deviceId: storedText(item.deviceId),
      groupId: storedText(item.groupId),
      deviceLabel: storedText(item.deviceLabel),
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
