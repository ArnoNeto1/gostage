// Textos das abas das listas (funções puras, testadas em tests/listText.test.ts).

/** O nome na aba: sem espaços nas pontas; vazio mostra "Lista". */
export const listTabName = (name: string): string => name.trim() || 'Lista'

/** Os selos da aba: ♪ = algo da lista está tocando; ● = há espera pendente nela. */
export function listTabStatus({ playing, waiting }: { playing: boolean; waiting: boolean }): string {
  return [playing ? '♪' : '', waiting ? '●' : ''].filter(Boolean).join(' ')
}

/** A dica da aba (`name` já pronto): o que os selos dizem, por extenso. */
export function listTabTitle(name: string, { playing, waiting }: { playing: boolean; waiting: boolean }): string {
  const parts = [playing ? 'tem música tocando' : '', waiting ? 'espera pendente' : ''].filter(Boolean)
  if (parts.length === 0) return name
  return `${name}: ${playing ? parts.join(' e ') : `tem ${parts[0]}`}`
}

/** A pergunta antes de excluir a lista (`count` = as linhas dela). */
export function deleteListQuestion(name: string, count: number): string {
  const quoted = `«${listTabName(name)}»`
  if (count <= 0) return `Excluir a lista ${quoted}?`
  return count === 1 ? `Excluir a lista ${quoted} e a 1 faixa dela?` : `Excluir a lista ${quoted} e as ${count} faixas dela?`
}

/**
 * Os ids das listas que têm algum disparo vivo, numa string (`|` entre eles, em ordem): a tela compara
 * strings, então não re-renderiza a cada snapshot do motor. `listByCue` = id da faixa → id da lista.
 */
export function playingListsSignature(channels: ReadonlyArray<{ cueId: string }>, listByCue: ReadonlyMap<string, string>): string {
  if (channels.length === 0) return ''
  const ids = new Set<string>()
  for (const channel of channels) {
    const listId = listByCue.get(channel.cueId)
    if (listId !== undefined) ids.add(listId)
  }
  return [...ids].sort().join('|')
}
