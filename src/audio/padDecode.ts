import { PadTooLongError, type AssetRegistry } from './AssetRegistry'
import { DECODE_CONCURRENCY, PAD_LONG_WARNING_SECONDS } from './constants'
import type { EngineNotice } from './types'

export interface PadDecodeHooks {
  /** Aviso ao operador sobre um áudio de efeito. */
  notice(level: EngineNotice['level'], message: string, assetId: string): void
  /** Um áudio ficou pronto (o pad já pode tocar). */
  onDecoded(): void
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * Bus B: decodifica os áudios dos efeitos para AudioBuffer, com concorrência limitada (protege a
 * RAM). Efeito longo avisa quanto de memória ocupa; falha de decodificação vira aviso.
 */
export function decodePadAudio(
  ctx: BaseAudioContext,
  registry: AssetRegistry,
  ids: readonly string[],
  hooks: PadDecodeHooks,
): Promise<void> {
  return registry.decodeAll(
    ctx,
    ids,
    DECODE_CONCURRENCY,
    (id, buffer) => {
      if (buffer.duration > PAD_LONG_WARNING_SECONDS) {
        const mb = Math.round((buffer.length * buffer.numberOfChannels * 4) / (1024 * 1024))
        const seconds = Math.round(buffer.duration)
        hooks.notice('warning', `Áudio de efeito longo (${seconds} s ≈ ${mb} MB de RAM). Prefira o roteiro.`, id)
      }
      hooks.onDecoded()
    },
    (id, err) =>
      hooks.notice(
        'error',
        err instanceof PadTooLongError
          ? `Áudio de efeito não carregado: ${err.message}`
          : `Não foi possível decodificar um áudio de efeito: ${errorMessage(err)}`,
        id,
      ),
  )
}
