import { describe, expect, it } from 'vitest'
import { AssetRegistry } from '../src/audio/AssetRegistry'

const fakeBuffer = (duration: number): AudioBuffer =>
  ({ duration, length: duration * 48000, numberOfChannels: 2 }) as unknown as AudioBuffer

/** Contexto falso cujas decodificações o teste resolve na mão. */
function controllableContext() {
  const pending: Array<(buffer: AudioBuffer) => void> = []
  const ctx = {
    decodeAudioData: () => new Promise<AudioBuffer>((resolve) => pending.push(resolve)),
  } as unknown as BaseAudioContext
  return { ctx, pending }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('AssetRegistry', () => {
  it('ObjectURL por contagem de referências: revoga só quando o último solta', () => {
    const registry = new AssetRegistry()
    registry.setBlob('a', new Blob([new Uint8Array([1, 2, 3])]))
    const first = registry.acquireUrl('a')
    const second = registry.acquireUrl('a')
    expect(first).toBe(second)
    registry.releaseUrl('a')
    expect(registry.liveUrlCount).toBe(1)
    registry.releaseUrl('a')
    expect(registry.liveUrlCount).toBe(0)
  })

  it('não entrega URL de asset que não está carregado', () => {
    expect(new AssetRegistry().acquireUrl('nada')).toBeNull()
  })

  it('decodificações simultâneas do mesmo asset viram uma só', async () => {
    const registry = new AssetRegistry()
    const { ctx, pending } = controllableContext()
    registry.setBlob('a', new Blob([new Uint8Array([1])]))
    registry.markPadAsset('a')
    const one = registry.decode(ctx, 'a')
    const two = registry.decode(ctx, 'a')
    expect(two).toBe(one)
    await settle()
    expect(pending).toHaveLength(1)
    const buffer = fakeBuffer(1)
    pending[0](buffer)
    await expect(one).resolves.toBe(buffer)
    expect(registry.getBuffer('a')).toBe(buffer)
  })

  it('decodificação antiga (de antes da troca de evento) não apaga a nova nem é guardada', async () => {
    const registry = new AssetRegistry()
    const { ctx, pending } = controllableContext()
    registry.setBlob('a', new Blob([new Uint8Array([1])]))
    registry.markPadAsset('a')
    const stale = registry.decode(ctx, 'a')
    await settle()

    // Troca de evento e volta: o mesmo asset é recarregado (Blob novo, vindo do banco).
    registry.clear()
    registry.setBlob('a', new Blob([new Uint8Array([1])]))
    registry.markPadAsset('a')
    const fresh = registry.decode(ctx, 'a')
    await settle()
    expect(pending).toHaveLength(2)

    pending[0](fakeBuffer(1)) // a antiga termina primeiro
    await stale
    expect(registry.getBuffer('a')).toBeUndefined()
    expect(registry.decode(ctx, 'a')).toBe(fresh) // ainda compartilha a nova, sem abrir uma terceira
    await settle()
    expect(pending).toHaveLength(2)

    const buffer = fakeBuffer(2)
    pending[1](buffer)
    await fresh
    expect(registry.getBuffer('a')).toBe(buffer)
  })

  it('decodeAll respeita a concorrência e reporta erro por asset', async () => {
    const registry = new AssetRegistry()
    let active = 0
    let peak = 0
    const ctx = {
      decodeAudioData: async () => {
        active++
        peak = Math.max(peak, active)
        await settle()
        active--
        return fakeBuffer(1)
      },
    } as unknown as BaseAudioContext
    for (const id of ['a', 'b', 'c', 'd']) registry.setBlob(id, new Blob([new Uint8Array([1])]))
    for (const id of ['a', 'b', 'c', 'd', 'ausente']) registry.markPadAsset(id)
    const decoded: string[] = []
    const failed: string[] = []
    await registry.decodeAll(ctx, ['a', 'b', 'c', 'd', 'ausente'], 2, (id) => decoded.push(id), (id) => failed.push(id))
    expect(peak).toBeLessThanOrEqual(2)
    expect(decoded.sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(failed).toEqual(['ausente'])
  })

  it('pad trocado/esvaziado: o buffer sai da RAM e decodificação atrasada não o traz de volta', async () => {
    const registry = new AssetRegistry()
    const { ctx, pending } = controllableContext()
    for (const id of ['a', 'b']) {
      registry.setBlob(id, new Blob([new Uint8Array([1])]))
      registry.markPadAsset(id)
    }
    const decodingA = registry.decode(ctx, 'a')
    await settle()
    pending[0](fakeBuffer(1))
    await decodingA
    expect(registry.getBuffer('a')).toBeDefined()

    registry.dropDecoded('a')
    expect(registry.getBuffer('a')).toBeUndefined()
    expect(registry.padAssetIds()).toEqual(['b'])
    expect(registry.hasBlob('a')).toBe(true) // o Blob fica: é só uma referência ao banco

    const decodingB = registry.decode(ctx, 'b')
    await settle()
    registry.dropDecoded('b') // esvaziado enquanto decodificava
    pending[1](fakeBuffer(1))
    await decodingB
    expect(registry.getBuffer('b')).toBeUndefined()
  })

  it('decodeAll pula o que deixou de ser pad enquanto esperava na fila', async () => {
    const registry = new AssetRegistry()
    const ctx = { decodeAudioData: async () => fakeBuffer(1) } as unknown as BaseAudioContext
    for (const id of ['a', 'b']) {
      registry.setBlob(id, new Blob([new Uint8Array([1])]))
      registry.markPadAsset(id)
    }
    registry.dropDecoded('b')
    const decoded: string[] = []
    await registry.decodeAll(ctx, ['a', 'b'], 1, (id) => decoded.push(id), () => undefined)
    expect(decoded).toEqual(['a'])
  })
})
