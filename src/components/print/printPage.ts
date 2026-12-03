/** O que a impressão usa da janela do navegador (os testes trocam por uma de mentira). */
export interface PrintHost {
  readonly document: { title: string }
  addEventListener(type: 'afterprint', listener: () => void, options: { once: true }): void
  print(): void
}

/**
 * Abre a impressão do navegador com o título `title` (ao salvar em PDF, o nome sugerido do arquivo
 * vem dele) e devolve o título de antes quando ela termina (`afterprint`). `done` roda assim que
 * `print()` volta: no Chrome e no Edge, com a janela de impressão já fechada e a folha já entregue.
 */
export function printPage(host: PrintHost, title: string, done: () => void): void {
  const previous = host.document.title
  host.document.title = title
  host.addEventListener(
    'afterprint',
    () => {
      host.document.title = previous
    },
    { once: true },
  )
  host.print()
  done()
}
