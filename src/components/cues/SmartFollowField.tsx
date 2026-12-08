import { useEffect } from 'react'
import { transitionSide } from '../../app/smartFollowSync'
import { planTransition } from '../../audio/transition/planTransition'
import { BEATS_CREDIT, SMART_FOLLOW_DESCRIPTION, describePlan, describeRhythm, smartFollowBlock } from '../../audio/transition/smartFollowText'
import { cuesOf, followTarget, loopsBack } from '../../domain/lists'
import { sequenceFor, sequenceLockText, withEffectiveFollow } from '../../domain/sequence'
import type { Cue } from '../../domain/types'
import { prioritizeRhythm, useRhythmQueue } from '../../services/rhythmQueue'
import { desktopSeparationHost, insideDesktopApp } from '../../services/separationHost'
import { useProjectStore } from '../../store/projectStore'
import { SwitchField } from '../common/fields'

/**
 * "Troca inteligente" no editor da faixa (dentro do bloco do "Emendar na próxima"): a opção, o motivo
 * de não poder ligar, a situação da análise das batidas desta faixa e da próxima, e o crédito do modelo.
 * Com a opção ligada, abrir o editor põe os dois áudios na frente da fila de análise.
 */
export function SmartFollowField({ cue: ownCue, update }: { cue: Cue; update: (patch: Partial<Cue>) => void }) {
  // Com o roteiro em sequência, valem os ajustes do roteiro (os da faixa ficam guardados, travados).
  const lists = useProjectStore((s) => s.project?.lists)
  const cue = lists ? withEffectiveFollow(ownCue, lists) : ownCue
  const locked = lists ? sequenceLockText(sequenceFor(ownCue, lists)) : null
  // A próxima dentro da lista da faixa (com o recomeçar, a última volta para a primeira música).
  const next = useProjectStore((s) => {
    const list = s.project?.lists.find((l) => l.id === ownCue.listId)
    if (!s.project || !list) return null
    const cues = cuesOf(s.project, list.id)
    const target = followTarget(cues, cues.findIndex((c) => c.id === ownCue.id), loopsBack(list))
    return target ? cues[target.index] : null
  })
  const own = useProjectStore((s) => (cue.assetId ? s.assets[cue.assetId] : undefined))
  const following = useProjectStore((s) => (next?.assetId ? s.assets[next.assetId] : undefined))
  const current = useRhythmQueue((s) => s.current)
  const unavailable = useRhythmQueue((s) => s.unavailable)
  const block = smartFollowBlock({ desktop: insideDesktopApp(), sharedBuffers: desktopSeparationHost() !== null, unavailable, tag: cue.tag })

  const ownId = cue.assetId
  const nextId = next?.assetId ?? null
  useEffect(() => {
    if (!cue.smartFollow) return
    return prioritizeRhythm([ownId, nextId].filter((id): id is string => id !== null))
  }, [cue.smartFollow, ownId, nextId])

  const line = (assetId: string | null, rhythm: typeof own, missing: string): string =>
    assetId === null ? missing : current === assetId ? 'Analisando as batidas…' : describeRhythm(rhythm?.rhythm, rhythm?.duration ?? 0)

  // Com as duas análises prontas, a linha da próxima diz o que a troca vai fazer (a mesma conta do plano).
  // Se o planejador falhar, cai no texto de quando não há plano (o editor não pode quebrar).
  let nextLine: string | null = null
  if (next !== null && nextId !== null && own?.rhythm && following?.rhythm) {
    try {
      nextLine = describePlan(planTransition(transitionSide(cue, own), transitionSide(next, following), cue.autoFollowSeconds).summary)
    } catch (error) {
      console.error('[SmartFollowField] falha ao descrever a troca', error)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <SwitchField
        label="Troca inteligente"
        description={locked ?? SMART_FOLLOW_DESCRIPTION}
        checked={cue.smartFollow}
        disabled={block !== null || locked !== null}
        onChange={(smartFollow) => update({ smartFollow })}
      />
      {block && <p className="text-xs text-warn">{block}</p>}
      {cue.smartFollow && (
        <div className="flex flex-col gap-0.5 text-xs text-dim">
          <p>Esta: {line(ownId, own, 'Esta faixa não tem áudio.')}</p>
          <p>
            {next === null
              ? 'Não há próxima faixa no roteiro.'
              : `Próxima (${next.name.trim() || 'sem nome'}): ${nextLine ?? line(nextId, following, 'A próxima faixa não tem áudio.')}`}
          </p>
        </div>
      )}
      <p className="text-xs text-faint">{BEATS_CREDIT}</p>
    </div>
  )
}
