// Trabalho longo na thread da página em fatias (gravar WAV, medir o pico...), cedendo a vez à
// interface entre elas. Usado pela separação de voz e pela extração do áudio dos vídeos; testado em
// tests/stemSeparation.test.ts.

/** Trabalho seguido na thread da página antes de ceder a vez à interface (ms). */
const SLICE_BUDGET_MS = 8

/**
 * Cede a vez a tudo o que está na fila da página: cliques, desenho da tela e os relógios (o
 * setInterval que guia o motor de áudio inclusive). Uma mensagem de MessageChannel entra no fim da
 * fila, como os relógios — o scheduler.yield() passaria na frente deles — e não tem o atraso mínimo
 * de 4 ms do setTimeout repetido.
 */
function yieldToUi(): Promise<void> {
  if (typeof MessageChannel !== 'function') return new Promise((resolve) => setTimeout(resolve, 0))
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

/**
 * Pausa entre as fatias de um trabalho longo na thread da página: confere o cancelamento toda vez (se
 * houver `signal`) e, passados `budgetMs` desde a última, cede a vez à interface. Cancelado, rejeita
 * com o motivo.
 */
export function slicePacer(signal?: AbortSignal, budgetMs = SLICE_BUDGET_MS): () => Promise<void> {
  let since = performance.now()
  return async () => {
    signal?.throwIfAborted()
    if (performance.now() - since < budgetMs) return
    await yieldToUi()
    signal?.throwIfAborted()
    since = performance.now()
  }
}
