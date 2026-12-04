import { beatBufferBytes } from '../src/services/beatProtocol'
import type { SeparationHost, SharedBufferEvent } from '../src/services/separationHost'
import { bufferBytes } from '../src/services/separationProtocol'

/** App de mentira: guarda o que a página manda e entrega mensagens e buffers (como o do WebView2). */
export class FakeHost implements SeparationHost {
  sent: object[] = []
  released: ArrayBuffer[] = []
  private messages = new Set<(data: unknown) => void>()
  private buffers = new Set<(event: SharedBufferEvent) => boolean>()
  post(message: object): void {
    this.sent.push(message)
  }
  onMessage(listener: (data: unknown) => void): () => void {
    this.messages.add(listener)
    return () => this.messages.delete(listener)
  }
  onBuffer(listener: (event: SharedBufferEvent) => boolean): () => void {
    this.buffers.add(listener)
    return () => this.buffers.delete(listener)
  }
  release(buffer: ArrayBuffer): void {
    this.released.push(buffer)
  }
  /** Alguém ainda ouve as mensagens ou os buffers (um canal aberto). */
  get listening(): boolean {
    return this.messages.size > 0 || this.buffers.size > 0
  }
  emit(data: unknown): void {
    for (const listener of this.messages) listener(data)
  }
  give(id: string, frames: number): ArrayBuffer {
    return this.deliver({ type: 'stagecue:separate:buffer', id, frames }, bufferBytes(frames))
  }
  /** Buffer de uma análise de batidas, como o app entrega ({ type: "…buffer", id, chunks }). */
  giveBeats(id: string, chunks: number): ArrayBuffer {
    return this.deliver({ type: 'stagecue:beats:buffer', id, chunks }, beatBufferBytes(chunks))
  }
  private deliver(additionalData: object, bytes: number): ArrayBuffer {
    const buffer = new ArrayBuffer(bytes)
    const event = { additionalData, getBuffer: () => buffer }
    if (![...this.buffers].some((listener) => listener(event))) this.release(buffer)
    return buffer
  }
}
