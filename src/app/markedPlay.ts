import { mediaKeyOf, type RowMedia } from '../audio/mediaSource'
import { isStep } from '../domain/steps'
import type { Cue } from '../domain/types'

export interface MarkedPlan {
  /** As marcadas com áudio, na ordem do roteiro: a primeira como está, as outras entrando por cima. */
  play: Cue[]
  /** As marcadas sem áudio (o operador é avisado). */
  skipped: Cue[]
  /** Nova próxima do TOCAR: `undefined` = não muda; `null` = fim do roteiro. */
  nextSelectedId: string | null | undefined
}

/**
 * "Tocar juntas" (ex.: música e locução na entrada dos formandos): todas no mesmo instante. Só a
 * primeira usa a transição dela (ex.: abaixar o que já tocava); as outras entram em "Sobrepor", senão
 * a locução com "Abaixar as anteriores" derrubaria a música do próprio grupo. Com menos de duas
 * marcadas no roteiro, nada toca. Se a próxima do TOCAR era uma das marcadas, ela pula para a faixa
 * depois da última marcada: o TOCAR seguinte não repete a música da entrada.
 * Linhas de passo (Volume, Esperar, Tocar juntas) marcadas não tocam nem contam.
 */
export function planMarkedPlay(
  cues: readonly Cue[],
  marked: ReadonlySet<string>,
  selectedId: string | null,
  /** Situação do arquivo da linha (`rowMedia` com o motor): vídeo que falta neste computador é pulado como música sem áudio. */
  media: (cue: Cue) => RowMedia = (cue) => (mediaKeyOf(cue) !== null ? 'ready' : 'none'),
): MarkedPlan {
  const inList = cues.filter((cue) => marked.has(cue.id) && !isStep(cue))
  if (inList.length < 2) return { play: [], skipped: [], nextSelectedId: undefined }
  const withAudio = inList.filter((cue) => media(cue) === 'ready')
  const play = withAudio.map((cue, i) => (i === 0 ? cue : { ...cue, transition: 'overlap' as const }))
  const skipped = inList.filter((cue) => media(cue) !== 'ready')
  let nextSelectedId: string | null | undefined
  if (selectedId !== null && marked.has(selectedId) && inList.some((cue) => cue.id === selectedId)) {
    const last = cues.indexOf(inList[inList.length - 1])
    nextSelectedId = last + 1 < cues.length ? cues[last + 1].id : null
  }
  return { play, skipped, nextSelectedId }
}
