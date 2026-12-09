import { ImageIcon, Images, Square } from 'lucide-react'
import { useMemo } from 'react'
import { isDesktopApp } from '../../app/desktopBridge'
import { projector } from '../../projector/types'
import type { ScreenEntry } from '../../projector/screenStack'
import { useProjectorStore } from '../../store/projectorStore'
import { useProjectStore } from '../../store/projectStore'
import { IconButton } from '../common/buttons'

type PhotoEntry = Extract<ScreenEntry, { kind: 'photo' | 'slideshow' }>

const isPhotoEntry = (e: ScreenEntry): e is PhotoEntry => e.kind === 'photo' || e.kind === 'slideshow'

/** Fotos e sequências que estão no telão agora (o vídeo já aparece como canal, com o ⏹ dele). Do mais novo ao mais antigo. */
export function usePhotoEntries(): PhotoEntry[] {
  const entries = useProjectorStore((s) => s.entries)
  const desktop = isDesktopApp()
  return useMemo(() => (desktop ? entries.filter(isPhotoEntry).reverse() : []), [entries, desktop])
}

/** Linhas de "Tocando agora" para foto e sequência: o ⏹ só tira do telão (volta o anterior ou a tela fixa). */
export function ScreenItems({ entries }: { entries: readonly PhotoEntry[] }) {
  return (
    <>
      {entries.map((entry) => (
        <ScreenItem key={entry.id} entry={entry} />
      ))}
    </>
  )
}

function ScreenItem({ entry }: { entry: PhotoEntry }) {
  // O nome é o da linha do roteiro que disparou.
  const name = useProjectStore((s) => s.project?.cues.find((c) => c.id === entry.id)?.name) ?? (entry.kind === 'photo' ? 'Foto' : 'Sequência de fotos')
  const Icon = entry.kind === 'photo' ? ImageIcon : Images
  const detail =
    entry.kind === 'photo'
      ? 'no telão'
      : `no telão · ${entry.assetIds.length} ${entry.assetIds.length === 1 ? 'foto' : 'fotos'}, ${String(entry.seconds).replace('.', ',')} s cada`
  return (
    <li className="flex items-center gap-2 rounded-lg border border-line bg-panel-2 px-2.5 py-2">
      <Icon size={18} className="shrink-0 text-go" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-display text-lg font-semibold">{name}</span>
      <span className="shrink-0 text-sm text-dim">{detail}</span>
      <IconButton label={`Tirar ${name} do telão`} tone="stop" onClick={() => projector().remove(entry.id)}>
        <Square size={14} fill="currentColor" aria-hidden />
      </IconButton>
    </li>
  )
}
