import type { FolderHandle, PermissionStateLike } from '../src/backup/folderCopy'
import type { WritableLike, ZipPart } from '../src/backup/zipWriter'

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/**
 * Pasta de mentira, como um FileSystemDirectoryHandle: arquivos na memória e gravação que só troca
 * o arquivo no `close()` (o `abort()` descarta o que foi gravado e o arquivo anterior fica).
 */
export class FakeFolder implements FolderHandle {
  readonly kind = 'directory' as const
  readonly files = new Map<string, Uint8Array>()
  /** Subpastas (a retenção nunca mexe nelas). */
  readonly folders = new Set<string>()
  permission: PermissionStateLike = 'granted'
  /** Chamado antes de cada pedaço gravado: para atrasar, falhar ou interromper no meio. */
  onWrite: ((fileName: string, index: number) => Promise<void> | void) | null = null
  /** Erro ao abrir o arquivo (pasta sumiu, sem permissão...). */
  failOpen: Error | null = null
  aborts = 0
  closes = 0
  readonly name: string

  constructor(name = 'Cópias do StageCue') {
    this.name = name
  }

  async getFileHandle(fileName: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<WritableLike> }> {
    if (this.failOpen) throw this.failOpen
    if (!this.files.has(fileName)) {
      if (!options?.create) throw new DOMException('Arquivo não encontrado', 'NotFoundError')
      // Como no Chrome: criar o handle já cria o arquivo, vazio.
      this.files.set(fileName, new Uint8Array(0))
    }
    return { createWritable: async () => this.writable(fileName) }
  }

  private writable(fileName: string): WritableLike {
    const chunks: Uint8Array[] = []
    let index = 0
    return {
      write: async (data: ZipPart) => {
        await this.onWrite?.(fileName, index++)
        chunks.push(data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data.slice())
      },
      close: async () => {
        this.closes += 1
        this.files.set(fileName, concat(chunks))
      },
      abort: async () => {
        this.aborts += 1
        chunks.length = 0
      },
    }
  }

  async removeEntry(fileName: string): Promise<void> {
    if (!this.files.delete(fileName)) throw new DOMException('Arquivo não encontrado', 'NotFoundError')
  }

  async *values(): AsyncGenerator<{ kind: 'file' | 'directory'; name: string }> {
    for (const name of this.folders) yield { kind: 'directory', name }
    for (const name of this.files.keys()) yield { kind: 'file', name }
  }

  async queryPermission(): Promise<PermissionStateLike> {
    return this.permission
  }

  async requestPermission(): Promise<PermissionStateLike> {
    if (this.permission === 'prompt') this.permission = 'granted'
    return this.permission
  }

  /** Arquivo pronto na pasta (cópias antigas, arquivos de outros programas). */
  put(fileName: string, bytes: readonly number[] = [1, 2, 3]): void {
    this.files.set(fileName, new Uint8Array(bytes))
  }

  blob(fileName: string): Blob {
    const bytes = this.files.get(fileName)
    if (!bytes) throw new Error(`"${fileName}" não está na pasta`)
    return new Blob([bytes.slice()])
  }

  names(): string[] {
    return [...this.files.keys()].sort()
  }
}
