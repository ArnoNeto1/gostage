import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CornerRightDown, ListMusic, Plus, Redo2, RotateCcw, SlidersHorizontal, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { redoEdit, undoEdit } from '../../app/controller'
import { hasFiles } from '../../app/dropGuard'
import { addCuesFromFiles } from '../../app/importActions'
import { playRegion } from '../../audio/decisions'
import type { Cue } from '../../domain/types'
import { sequenceToggleLabel } from '../../domain/sequence'
import { AUDIO_ACCEPT_ATTR } from '../../domain/validation'
import { formatDuration } from '../../lib/time'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore, type LibraryTarget } from '../../store/uiStore'
import { IconButton, TextButton } from '../common/buttons'
import { LibraryButton } from '../library/LibraryButton'
import { EcadButton } from '../ecad/EcadButton'
import { PrintButton } from '../print/PrintDialog'
import { CueRow } from './CueRow'
import { GoButton } from './GoButton'
import { MarkedBar } from './MarkedBar'

const EMPTY_CUES: Cue[] = []
/** A biblioteca aberta pelo roteiro põe o som numa faixa nova no fim. */
const CUE_TARGET: LibraryTarget = { kind: 'cue' }

/** Painel esquerdo: GO + roteiro em sequência (arrastável e aceitando arquivos do PC no modo edição). */
export function CueListPanel() {
  const cues = useProjectStore((s) => s.project?.cues ?? EMPTY_CUES)
  const assets = useProjectStore((s) => s.assets)
  const live = useUiStore((s) => s.mode === 'live')
  const selectedId = useUiStore((s) => s.selectedCueId)
  const listRef = useRef<HTMLOListElement>(null)
  const dragDepth = useRef(0)
  const [dropping, setDropping] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const ids = useMemo(() => cues.map((c) => c.id), [cues])

  const totalSeconds = useMemo(
    () =>
      cues.reduce((sum, cue) => {
        const duration = cue.assetId ? (assets[cue.assetId]?.duration ?? 0) : 0
        const { length } = playRegion(duration, cue.trimIn, cue.trimOut)
        return Number.isFinite(length) ? sum + length : sum
      }, 0),
    [cues, assets],
  )

  // A próxima cue fica sempre à vista: ao avançar com GO, a lista rola até ela.
  useEffect(() => {
    if (!selectedId) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-cue-id="${selectedId}"]`)
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedId])

  // Entrou no ao vivo no meio de um arraste: some com o aviso de soltar.
  useEffect(() => {
    if (live) {
      dragDepth.current = 0
      setDropping(false)
    }
  }, [live])

  const summary = `${cues.length === 1 ? '1 faixa' : `${cues.length} faixas`}, ${formatDuration(totalSeconds)} no total`

  const onDragEnd = ({ active, over }: DragEndEvent): void => {
    if (!over || active.id === over.id) return
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from >= 0 && to >= 0) useProjectStore.getState().moveCue(from, to)
  }

  const importFiles = (files: File[]): void => {
    if (files.length > 0 && progress === null) void addCuesFromFiles(files, setProgress)
  }

  // Arquivos do PC soltos no roteiro viram cues no fim da lista (só no modo edição).
  const fileDrop = live
    ? {}
    : {
        onDragEnter: (event: DragEvent) => {
          if (!hasFiles(event)) return
          dragDepth.current += 1
          setDropping(true)
        },
        onDragOver: (event: DragEvent) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        },
        onDragLeave: (event: DragEvent) => {
          if (!hasFiles(event)) return
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDropping(false)
        },
        onDrop: (event: DragEvent) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          dragDepth.current = 0
          setDropping(false)
          importFiles(Array.from(event.dataTransfer.files))
        },
      }

  return (
    <section
      aria-label="Roteiro do evento"
      className="relative flex min-h-0 flex-col rounded-xl border border-line bg-panel"
      {...fileDrop}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <h2 className="font-display text-2xl font-semibold" title={summary}>
          Roteiro do evento
        </h2>
        {/* Em tela estreita o resumo vira dica do título: os botões cabem na mesma linha. */}
        <span className="hidden text-sm text-dim xl:inline">{summary}</span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {!live && <UndoRedoButtons />}
          {!live && <ResetPlayedButton />}
          {/* O botão mostra o estado; no ao vivo ele só aparece ligado, para desligar. */}
          <SequenceControls live={live} />
          <PrintButton />
          {!live && <EcadButton compactBelow="2xl" />}
          {!live && <LibraryButton target={CUE_TARGET} compactBelow="wide" />}
          {!live && <AddAudioButton progress={progress} onFiles={importFiles} />}
        </div>
      </div>
      {/* TOCAR e "Tocar juntas" na mesma linha: a lista fica com o espaço. */}
      <div className="flex gap-2 px-3 pt-3">
        <GoButton />
        <MarkedBar />
      </div>
      {cues.length === 0 ? (
        <EmptyState live={live} progress={progress} onFiles={importFiles} />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ol ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
              {cues.map((cue, index) => (
                <CueRow key={cue.id} cue={cue} index={index} selected={cue.id === selectedId} live={live} />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      {dropping && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-go bg-base/85">
          <p className="font-display text-2xl font-semibold text-go">Solte para adicionar ao fim do roteiro</p>
        </div>
      )}
    </section>
  )
}

function AddAudioButton({ progress, onFiles }: { progress: string | null; onFiles: (files: File[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <TextButton
        tone="go"
        disabled={progress !== null}
        icon={<Plus size={16} aria-hidden />}
        onClick={() => inputRef.current?.click()}
      >
        {progress ?? 'Adicionar áudios'}
      </TextButton>
      <input
        ref={inputRef}
        type="file"
        accept={AUDIO_ACCEPT_ATTR}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          onFiles(files)
        }}
      />
    </>
  )
}

/**
 * Desfazer/Refazer (modo edição). Só os ícones, para o cabeçalho caber numa linha num notebook de
 * 1366 px; o nome do botão e a dica dizem o que será desfeito ou refeito.
 */
function UndoRedoButtons() {
  const undoLabel = useProjectStore((s) => s.history.past.at(-1)?.label ?? null)
  const redoLabel = useProjectStore((s) => s.history.future.at(-1)?.label ?? null)
  return (
    <>
      <IconButton
        label={undoLabel === null ? 'Desfazer (nada para desfazer)' : `Desfazer: ${undoLabel} (Ctrl+Z)`}
        disabled={undoLabel === null}
        onClick={() => void undoEdit()}
      >
        <Undo2 size={17} aria-hidden />
      </IconButton>
      <IconButton
        label={redoLabel === null ? 'Refazer (nada para refazer)' : `Refazer: ${redoLabel} (Ctrl+Y)`}
        disabled={redoLabel === null}
        onClick={() => void redoEdit()}
      >
        <Redo2 size={17} aria-hidden />
      </IconButton>
    </>
  )
}

function ResetPlayedButton() {
  const any = usePlaybackStore((s) => Object.keys(s.played).length > 0)
  if (!any) return null
  return (
    <TextButton
      icon={<RotateCcw size={15} aria-hidden />}
      title="Limpar marcas: apaga as marcas de já tocada (por exemplo, depois do ensaio)"
      compactBelow="wide"
      onClick={() => usePlaybackStore.getState().resetPlayed()}
    >
      Limpar marcas
    </TextButton>
  )
}

function EmptyState({ live, progress, onFiles }: { live: boolean; progress: string | null; onFiles: (files: File[]) => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <ListMusic size={40} className="text-faint" aria-hidden />
      <p className="max-w-sm text-dim">
        {live
          ? 'O roteiro está vazio. Volte ao modo edição para adicionar os áudios do evento.'
          : 'O roteiro está vazio. Adicione os áudios na ordem em que vão tocar, ou arraste os arquivos do computador para cá.'}
      </p>
      {!live && <AddAudioButton progress={progress} onFiles={onFiles} />}
    </div>
  )
}

/**
 * "Tocar em sequência" liga a emenda de todas as faixas; ligado, o botão fica verde e vira "Desligar
 * sequência (N s)" — o texto diz o que o clique faz (as duas mudanças entram no Desfazer). No ao vivo
 * ele só aparece ligado, para desligar: ligar fica no modo edição, junto da engrenagem dos ajustes
 * (segundos, troca e "Aplicar a todas"). Ligar com uma faixa tocando vale a partir da próxima: a que
 * toca segue o ajuste de quando começou; desligar vale na hora (o controlador confere ao emendar).
 */
function SequenceControls({ live }: { live: boolean }) {
  const on = useProjectStore((s) => s.project?.settings.sequenceFollow ?? false)
  const label = useProjectStore((s) => (s.project ? sequenceToggleLabel(s.project.settings) : 'Tocar em sequência'))
  if (live && !on) return null
  const toggle = (): void => {
    const settings = useProjectStore.getState().project?.settings
    if (settings) useProjectStore.getState().updateSettings({ sequenceFollow: !settings.sequenceFollow })
  }
  return (
    <div className="flex items-center gap-1">
      <TextButton
        icon={<CornerRightDown size={16} aria-hidden />}
        tone={on ? 'go' : 'neutral'}
        title={on ? 'Toda faixa emenda na próxima. Clique para desligar.' : 'Toda faixa emenda na próxima com os mesmos ajustes'}
        compactBelow="xl"
        onClick={toggle}
      >
        {label}
      </TextButton>
      {!live && (
        <IconButton label="Ajustes da sequência" onClick={() => useUiStore.getState().openDialog('sequence')}>
          <SlidersHorizontal size={16} aria-hidden />
        </IconButton>
      )}
    </div>
  )
}
