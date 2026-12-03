/** O arraste traz arquivos do PC? */
export function hasFiles(event: { dataTransfer: DataTransfer | null }): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false
}

/**
 * Arquivo solto fora das áreas de soltar faria o navegador abri-lo — saindo do StageCue
 * no meio do evento. Esta guarda anula esse comportamento na janela inteira.
 */
export function installDropGuard(): () => void {
  const onDragOver = (event: DragEvent): void => {
    if (!hasFiles(event)) return
    // Uma área de soltar já tratou (e escolheu o efeito "copiar")? Então não mexe.
    const handledByZone = event.defaultPrevented
    event.preventDefault()
    // Fora de uma área de soltar, o cursor mostra "não permitido".
    if (!handledByZone && event.dataTransfer) event.dataTransfer.dropEffect = 'none'
  }
  const onDrop = (event: DragEvent): void => {
    if (hasFiles(event)) event.preventDefault()
  }
  window.addEventListener('dragover', onDragOver)
  window.addEventListener('drop', onDrop)
  return () => {
    window.removeEventListener('dragover', onDragOver)
    window.removeEventListener('drop', onDrop)
  }
}
