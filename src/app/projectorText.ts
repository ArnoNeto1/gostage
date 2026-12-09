import type { ScreenInfo } from '../store/projectorStore'

export const ONLY_ONE_HINT = 'Só um monitor ligado. Para usar o projetor, aperte Win+P e escolha Estender.'

/** Rótulo do botão do cabeçalho: fechado, aberto, ou aberto com o telão apagado. */
export function projectorButtonLabel(open: boolean, blank: boolean): string {
  if (!open) return 'Telão'
  return blank ? 'Telão apagado' : 'Telão aberto'
}

/** Linha de um monitor na janela do telão: nome, tamanho e, no da janela do GoStage, o aviso. */
export function screenLabel(s: ScreenInfo): string {
  return `${s.name} · ${s.width}×${s.height}${s.hasApp ? ' (este é o do GoStage)' : ''}`
}
