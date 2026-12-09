import type { AssetLoudness } from '../domain/types'
import { levelingGainDb, padSizeProblem } from './decisions'
import { dbToLin } from './metering'

/** Áudio que não pode virar efeito (longo demais para decodificar inteiro na RAM). */
export class PadTooLongError extends Error {}

interface UrlEntry {
  url: string
  refs: number
}

/**
 * Áudios do evento aberto, do ponto de vista do motor.
 * - Bus A: uma ObjectURL por asset, com contagem de referências (revogada quando ninguém mais usa),
 *   e o ganho de "Nivelar o volume das músicas" de cada um.
 * - Bus B: AudioBuffer decodificado em cache, com decodificação deduplicada.
 * Assets são imutáveis: arquivo novo sempre recebe id novo.
 */
export class AssetRegistry {
  private readonly blobs = new Map<string, Blob>()
  private readonly durations = new Map<string, number>()
  private readonly loudness = new Map<string, AssetLoudness>()
  private readonly urls = new Map<string, UrlEntry>()
  /** Vídeos da pasta "midia" do app: URL fixa (sem ObjectURL, sem contagem). */
  private readonly fixedUrls = new Map<string, string>()
  private readonly buffers = new Map<string, AudioBuffer>()
  private readonly decoding = new Map<string, Promise<AudioBuffer>>()
  /** Áudios de efeito cuja última decodificação falhou (o editor mostra, em vez de "carregando"). */
  private readonly decodeFailures = new Set<string>()
  private readonly padAssets = new Set<string>()
  /** "Nivelar o volume das músicas" (ajuste do evento aberto; ligado por padrão). */
  private leveling = true

  setBlob(assetId: string, blob: Blob, duration = 0): void {
    this.blobs.set(assetId, blob)
    if (duration > 0) this.durations.set(assetId, duration)
  }

  hasBlob(assetId: string): boolean {
    return this.blobs.has(assetId)
  }

  /** Vídeo da pasta "midia": toca direto da URL do app (chave `video:‹arquivo›`). */
  setUrl(key: string, url: string, duration = 0): void {
    this.fixedUrls.set(key, url)
    if (duration > 0) this.durations.set(key, duration)
  }

  /** O motor tem o arquivo desta chave (Blob do banco ou URL da pasta "midia")? */
  hasSource(key: string): boolean {
    return this.blobs.has(key) || this.fixedUrls.has(key)
  }

  /** Duração conhecida (s); 0 se desconhecida. */
  getDuration(assetId: string): number {
    return this.durations.get(assetId) ?? 0
  }

  /** Volume medido do áudio (`null` = ainda não medido). */
  setLoudness(assetId: string, loudness: AssetLoudness | null): void {
    if (loudness) this.loudness.set(assetId, loudness)
    else this.loudness.delete(assetId)
  }

  /** Liga/desliga o nivelamento. `true` se mudou (aí quem toca precisa ir ao ganho novo). */
  setLeveling(on: boolean): boolean {
    if (this.leveling === on) return false
    this.leveling = on
    return true
  }

  /**
   * Ganho linear do nivelamento para este áudio (só faixas do roteiro usam). 1 = sem ajuste:
   * nivelamento desligado, ou áudio ainda não medido (toca como está).
   */
  levelingGain(assetId: string): number {
    return this.leveling ? dbToLin(levelingGainDb(this.loudness.get(assetId))) : 1
  }

  /** Pega a ObjectURL do asset (incrementa referências). Sempre pareie com `releaseUrl`. */
  acquireUrl(assetId: string): string | null {
    const fixed = this.fixedUrls.get(assetId)
    if (fixed) return fixed
    const blob = this.blobs.get(assetId)
    if (!blob) return null
    let entry = this.urls.get(assetId)
    if (!entry) {
      entry = { url: URL.createObjectURL(blob), refs: 0 }
      this.urls.set(assetId, entry)
    }
    entry.refs += 1
    return entry.url
  }

  releaseUrl(assetId: string): void {
    const entry = this.urls.get(assetId)
    if (!entry) return
    entry.refs -= 1
    if (entry.refs <= 0) {
      URL.revokeObjectURL(entry.url)
      this.urls.delete(assetId)
    }
  }

  markPadAsset(assetId: string): void {
    this.padAssets.add(assetId)
  }

  /** O áudio está marcado como de efeito (preparado ou na fila para decodificar)? */
  isPadAsset(assetId: string): boolean {
    return this.padAssets.has(assetId)
  }

  /** Assets marcados como de pad que estão carregados. */
  padAssetIds(): string[] {
    return [...this.padAssets].filter((id) => this.blobs.has(id))
  }

  getBuffer(assetId: string): AudioBuffer | undefined {
    return this.buffers.get(assetId)
  }

  /** A última tentativa de decodificar este áudio de efeito falhou (arquivo ilegível)? */
  hasDecodeFailed(assetId: string): boolean {
    return this.decodeFailures.has(assetId)
  }

  /** Decodifica (uma vez) para AudioBuffer. Chamadas simultâneas compartilham a mesma decodificação. */
  decode(ctx: BaseAudioContext, assetId: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(assetId)
    if (cached) return Promise.resolve(cached)
    const inflight = this.decoding.get(assetId)
    if (inflight) return inflight
    const blob = this.blobs.get(assetId)
    if (!blob) return Promise.reject(new Error('Áudio não está carregado'))
    // Nem tenta: decodificar horas de áudio derrubaria o app (vale também para eventos antigos).
    const problem = padSizeProblem(this.getDuration(assetId), blob.size)
    if (problem) {
      this.decodeFailures.add(assetId)
      return Promise.reject(new PadTooLongError(problem))
    }
    this.decodeFailures.delete(assetId)
    const task = blob
      .arrayBuffer()
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => {
        // Só guarda se o asset continua o mesmo e ainda é de algum pad
        // (o evento pode ter sido trocado, ou o pad trocado/esvaziado, no meio).
        if (this.blobs.get(assetId) === blob && this.padAssets.has(assetId)) this.buffers.set(assetId, buffer)
        return buffer
      })
      .catch((err: unknown) => {
        if (this.blobs.get(assetId) === blob) this.decodeFailures.add(assetId)
        throw err
      })
      .finally(() => {
        // Só remove a si mesma: após uma troca de evento, outra decodificação pode já estar no lugar.
        if (this.decoding.get(assetId) === task) this.decoding.delete(assetId)
      })
    this.decoding.set(assetId, task)
    return task
  }

  /** Decodifica vários com concorrência limitada (protege a RAM). Cada resultado/erro vai para o callback. */
  async decodeAll(
    ctx: BaseAudioContext,
    assetIds: readonly string[],
    concurrency: number,
    onDecoded: (assetId: string, buffer: AudioBuffer) => void,
    onError: (assetId: string, err: unknown) => void,
  ): Promise<void> {
    const queue = assetIds.filter((id) => !this.buffers.has(id))
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        if (!this.padAssets.has(id)) continue // pad trocado/esvaziado enquanto esperava na fila
        try {
          onDecoded(id, await this.decode(ctx, id))
        } catch (err) {
          onError(id, err)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
  }

  /**
   * Nenhum pad usa mais este áudio: solta o AudioBuffer (≈ 10 MB por minuto) e a marca de pad.
   * O Blob fica (é só uma referência ao IndexedDB). Vozes tocando seguram o próprio buffer até o fim.
   */
  dropDecoded(assetId: string): void {
    this.buffers.delete(assetId)
    this.decodeFailures.delete(assetId)
    this.padAssets.delete(assetId)
  }

  removeAsset(assetId: string): void {
    this.blobs.delete(assetId)
    this.fixedUrls.delete(assetId)
    this.durations.delete(assetId)
    this.loudness.delete(assetId)
    this.buffers.delete(assetId)
    this.decodeFailures.delete(assetId)
    this.padAssets.delete(assetId)
    // Uma URL em uso continua válida até o último releaseUrl, que a revoga.
  }

  /** Troca de evento: esquece tudo. URLs ainda em uso são revogadas no último releaseUrl. */
  clear(): void {
    this.blobs.clear()
    this.fixedUrls.clear()
    this.durations.clear()
    this.loudness.clear()
    this.buffers.clear()
    this.decoding.clear()
    this.decodeFailures.clear()
    this.padAssets.clear()
    for (const [id, entry] of this.urls) {
      if (entry.refs <= 0) {
        URL.revokeObjectURL(entry.url)
        this.urls.delete(id)
      }
    }
  }

  /** RAM aproximada ocupada pelos AudioBuffers (bytes). */
  bufferBytes(): number {
    let total = 0
    for (const b of this.buffers.values()) total += b.length * b.numberOfChannels * 4
    return total
  }

  /** ObjectURLs vivas (diagnóstico de vazamento). */
  get liveUrlCount(): number {
    return this.urls.size
  }
}
