import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CornerRightDown, ListMusic, Plus, Redo2, RotateCcw, SlidersHorizontal, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { redoEdit, undoEdit } from '../../app/controller'
import { hasFiles } from '../../app/dropGuard'
import { isDesktopApp } from '../../app/desktopBridge'
import { addCuesFromFiles, type VideoMode } from '../../app/importActions'
import { playRegion } from '../../audio/decisions'
import { cuesOf } from '../../domain/lists'
import type { Cue } from '../../domain/types'
import { groupOwners, isStep } from '../../domain/steps'
import { cueMediaDuration, isScreenVideoFile } from '../../domain/screen'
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
import { StepAddMenu } from './StepAddMenu'
import { ListTabs } from './ListTabs'
import { StepRow } from './StepRow'
import { VideoImportChoice } from './VideoImportChoice'

const EMPTY_CUES: Cue[] = []
/** A biblioteca aberta pelo roteiro põe o som numa faixa nova no fim. */
/** Painel esquerdo: roteiro em sequência (arrastável e aceitando arquivos do PC). O TOCAR fica no topo. */
export function CueListPanel() {
  const allCues = useProjectStore((s) => s.project?.cues ?? EMPTY_CUES)
  const activeListId = useUiStore((s) => s.activeListId)
  const listName = useProjectStore((s) => s.project?.lists.find((l) => l.id === activeListId)?.name ?? '')
  const manyLists = useProjectStore((s) => (s.project?.lists.length ?? 1) > 1)
  // Só as linhas da aba aberta; a ordem de cada lista é a ordem das faixas dela no evento.
  const cues = useMemo(() => cuesOf({ cues: allCues }, activeListId), [allCues, activeListId])
  // A biblioteca guarda a lista do clique: o som entra nela mesmo se a aba mudar durante o download.
  const libraryTarget = useMemo<LibraryTarget>(() => ({ kind: 'cue', listId: activeListId }), [activeListId])
  const assets = useProjectStore((s) => s.assets)
  const selectedId = useUiStore((s) => s.selectedCueId)
  const listRef = useRef<HTMLOListElement>(null)
  const dragDepth = useRef(0)
  const [dropping, setDropping] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const ids = useMemo(() => cues.map((c) => c.id), [cues])

  const owners = useMemo(() => groupOwners(cues), [cues])
  const musicCount = useMemo(() => cues.filter((c) => !isStep(c)).length, [cues])

  const totalSeconds = useMemo(
    () =>
      cues.reduce((sum, cue) => {
        if (isStep(cue)) return sum
        const duration = cueMediaDuration(cue, assets)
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

  const summary = `${musicCount === 1 ? '1 faixa' : `${musicCount} faixas`}, ${formatDuration(totalSeconds)} no total`

  const onDragEnd = ({ active, over }: DragEndEvent): void => {
    if (!over || active.id === over.id) return
    // Os índices do `moveCue` são os do evento inteiro; as duas linhas são da mesma lista (só ela está à vista).
    // Guarda explícita: arrastar nunca muda a faixa de lista (isso é o "Mover para a lista").
    const from = allCues.findIndex((c) => c.id === active.id)
    const to = allCues.findIndex((c) => c.id === over.id)
    if (from < 0 || to < 0 || allCues[from].listId !== allCues[to].listId) return
    useProjectStore.getState().moveCue(from, to)
  }

  // Vídeos no app de Windows: uma pergunta por importação ("Vídeo no telão" ou "Só o som"); a lista é a do clique.
  const [videoAsk, setVideoAsk] = useState<{ files: File[]; listId: string } | null>(null)
  const importFiles = (files: File[]): void => {
    if (files.length === 0 || progress !== null || videoAsk !== null) return
    if (isDesktopApp() && files.some(isScreenVideoFile)) setVideoAsk({ files, listId: activeListId })
    else void addCuesFromFiles(files, setProgress, activeListId)
  }
  const chooseVideoMode = (mode: VideoMode): void => {
    if (!videoAsk) return
    setVideoAsk(null)
    void addCuesFromFiles(videoAsk.files, setProgress, videoAsk.listId, mode)
  }

  // Arquivos do PC soltos no roteiro viram cues no fim da lista.
  const fileDrop = {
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
      <ListTabs />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <h2 className="font-display text-2xl font-semibold" title={summary}>
          Roteiro do evento
        </h2>
        {/* Em tela estreita o resumo vira dica do título: os botões cabem na mesma linha. */}
        <span className="hidden text-sm text-dim xl:inline">{summary}</span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <UndoRedoButtons />
          <ResetPlayedButton />
          <SequenceControls />
          <PrintButton />
          <EcadButton compactBelow="2xl" />
          <LibraryButton target={libraryTarget} compactBelow="wide" />
          <StepAddMenu />
          <AddAudioButton progress={progress} onFiles={importFiles} />
        </div>
      </div>
      {cues.length === 0 ? (
        <EmptyState progress={progress} onFiles={importFiles} manyLists={manyLists} />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ol ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
              {cues.map((cue, index) => {
                const selected = cue.id === selectedId
                const inGroup = owners.has(cue.id)
                const next = cues[index + 1]
                return isStep(cue) ? (
                  <StepRow key={cue.id} cue={cue} index={index} selected={selected} inGroup={inGroup} />
                ) : (
                  <CueRow
                    key={cue.id}
                    cue={cue}
                    index={index}
                    selected={selected}
                    inGroup={inGroup}
                    nextIsStep={next !== undefined && isStep(next)}
                  />
                )
              })}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      {videoAsk && (
        <VideoImportChoice
          count={videoAsk.files.filter(isScreenVideoFile).length}
          onChoose={chooseVideoMode}
          onCancel={() => setVideoAsk(null)}
        />
      )}
      {dropping && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-go bg-base/85">
          <p className="font-display text-2xl font-semibold text-go">
            {manyLists ? `Solte para adicionar ao fim da lista «${listName}»` : 'Solte para adicionar ao fim do roteiro'}
          </p>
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
 * Desfazer/Refazer. Só os ícones, para o cabeçalho caber numa linha num notebook de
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

function EmptyState({ progress, onFiles, manyLists }: { progress: string | null; onFiles: (files: File[]) => void; manyLists: boolean }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <ListMusic size={40} className="text-faint" aria-hidden />
      <p className="max-w-sm text-dim">
        {manyLists ? 'Esta lista está vazia.' : 'O roteiro está vazio.'} Adicione os áudios na ordem em que vão tocar, ou arraste os arquivos do computador para cá.
      </p>
      <AddAudioButton progress={progress} onFiles={onFiles} />
    </div>
  )
}

/**
 * "Tocar em sequência" liga a emenda de todas as faixas; ligado, o botão fica verde e vira "Desligar
 * sequência (N s)" — o texto diz o que o clique faz (as duas mudanças entram no Desfazer). A engrenagem
 * ao lado abre os ajustes (segundos, troca e "Aplicar a todas"). Ligar com uma faixa tocando vale a partir
 * da próxima: a que toca segue o ajuste de quando começou; desligar vale na hora (o controlador confere
 * ao emendar).
 */
function SequenceControls() {
  // A sequência é da lista da aba aberta.
  const activeListId = useUiStore((s) => s.activeListId)
  const on = useProjectStore((s) => s.project?.lists.find((l) => l.id === activeListId)?.sequenceFollow ?? false)
  const label = useProjectStore((s) => {
    const list = s.project?.lists.find((l) => l.id === activeListId)
    return list ? sequenceToggleLabel(list) : 'Tocar em sequência'
  })
  const toggle = (): void => {
    const list = useProjectStore.getState().project?.lists.find((l) => l.id === activeListId)
    if (list) useProjectStore.getState().updateList(list.id, { sequenceFollow: !list.sequenceFollow })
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
      <IconButton label="Ajustes da sequência" onClick={() => useUiStore.getState().openDialog('sequence')}>
        <SlidersHorizontal size={16} aria-hidden />
      </IconButton>
    </div>
  )
}
