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
  emit(data: unknown): void {
    for (const listener of this.messages) listener(data)
  }
  give(id: string, frames: number): ArrayBuffer {
    const buffer = new ArrayBuffer(bufferBytes(frames))
    const event = { additionalData: { type: 'stagecue:separate:buffer', id, frames }, getBuffer: () => buffer }
    if (![...this.buffers].some((listener) => listener(event))) this.release(buffer)
    return buffer
  }
}
