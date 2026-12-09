import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { FolderOpen, GripVertical, ImagePlus, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { MAX_SLIDES, PHOTO_ACCEPT_ATTR, SLIDE_SECONDS, isPhotoFile } from '../../domain/screen'
import type { CueStep, PhotoStep, SlideshowStep } from '../../domain/types'
import { importPhotoFile, importPhotoFiles } from '../../services/photoService'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Field, SliderField, formatSeconds } from '../common/fields'
import { PhotoThumb } from './PhotoThumb'

const warn = (message: string): void => useUiStore.getState().pushToast('warning', message)

/** Grava no passo como ele está AGORA (a importação demora e o passo pode ter mudado). */
function patchNow(cueId: string, patch: (step: CueStep) => CueStep | null): void {
  const cue = useProjectStore.getState().project?.cues.find((c) => c.id === cueId)
  if (!cue?.step) return
  const next = patch(cue.step)
  if (next) useProjectStore.getState().updateCue(cueId, { step: next })
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'Não deu para importar a foto.')

/** Foto única: miniatura, nome e botão de escolher/trocar. */
export function PhotoFields({ cueId, step }: { cueId: string; step: PhotoStep }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const name = useProjectStore((s) => (step.assetId ? s.assets[step.assetId]?.name : undefined))

  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) return
    setBusy(true)
    try {
      const meta = await importPhotoFile(file)
      patchNow(cueId, (s) => (s.kind === 'photo' ? { ...s, assetId: meta.id } : null))
    } catch (error) {
      warn(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Field label="Foto" hint="Aparece no telão em 1920×1080, com fusão de 0,5 s.">
      <div className="flex items-center gap-3">
        <PhotoThumb assetId={step.assetId} className="h-20 w-32" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
          <span className="max-w-full truncate text-sm">{name ?? 'Nenhuma foto escolhida'}</span>
          <TextButton icon={<ImagePlus size={15} aria-hidden />} disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? 'Importando...' : step.assetId ? 'Trocar foto' : 'Escolher foto'}
          </TextButton>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={PHOTO_ACCEPT_ATTR}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            void pick(file)
          }}
        />
      </div>
    </Field>
  )
}

/** Sequência: lista arrastável das fotos, adicionar arquivos ou pasta, tirar uma, e o tempo de cada. */
export function SlideshowFields({ cueId, step }: { cueId: string; step: SlideshowStep }) {
  const filesRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const setIds = (assetIds: string[]): void =>
    patchNow(cueId, (s) => (s.kind === 'slideshow' ? { ...s, assetIds: assetIds.slice(0, MAX_SLIDES) } : null))

  const add = async (picked: File[], fromFolder: boolean): Promise<void> => {
    // Uma pasta traz de tudo: fica só o que é foto, e o resto é avisado (importPhotoFiles pararia no primeiro arquivo ruim).
    const photos = picked.filter(isPhotoFile)
    const skipped = picked.length - photos.length
    if (skipped > 0 && fromFolder) {
      warn(skipped === 1 ? '1 arquivo da pasta não é foto e ficou de fora.' : `${skipped} arquivos da pasta não são fotos e ficaram de fora.`)
    }
    if (photos.length === 0) {
      if (picked.length > 0 && !fromFolder) warn('Escolha fotos JPG, PNG ou WebP.')
      return
    }
    try {
      const metas = await importPhotoFiles(photos, (done, total) => setProgress(`Importando ${done} de ${total}...`))
      patchNow(cueId, (s) =>
        s.kind === 'slideshow' ? { ...s, assetIds: [...new Set([...s.assetIds, ...metas.map((m) => m.id)])].slice(0, MAX_SLIDES) } : null,
      )
    } catch (error) {
      warn(errorText(error))
    } finally {
      setProgress(null)
    }
  }

  const onDragEnd = ({ active, over }: DragEndEvent): void => {
    if (!over || active.id === over.id) return
    const from = step.assetIds.indexOf(String(active.id))
    const to = step.assetIds.indexOf(String(over.id))
    if (from >= 0 && to >= 0) setIds(arrayMove(step.assetIds, from, to))
  }

  const full = step.assetIds.length >= MAX_SLIDES
  return (
    <>
      <Field label={`Fotos (${step.assetIds.length})`} hint="Arraste para mudar a ordem. As fotos entram uma depois da outra, com fusão de 1 s.">
        {step.assetIds.length === 0 ? (
          <p className="text-sm text-faint">Nenhuma foto ainda.</p>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={step.assetIds} strategy={verticalListSortingStrategy}>
              <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-md border border-line bg-base p-1.5">
                {step.assetIds.map((id, i) => (
                  <SlideItem key={id} id={id} number={i + 1} onRemove={() => setIds(step.assetIds.filter((x) => x !== id))} />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <TextButton icon={<ImagePlus size={15} aria-hidden />} disabled={progress !== null || full} onClick={() => filesRef.current?.click()}>
            Adicionar fotos
          </TextButton>
          <TextButton icon={<FolderOpen size={15} aria-hidden />} disabled={progress !== null || full} onClick={() => folderRef.current?.click()}>
            Adicionar pasta
          </TextButton>
          {progress && <span className="text-sm text-dim">{progress}</span>}
          {full && <span className="text-xs text-warn">Limite de {MAX_SLIDES} fotos.</span>}
        </div>
        <input
          ref={filesRef}
          type="file"
          accept={PHOTO_ACCEPT_ATTR}
          multiple
          hidden
          onChange={(e) => {
            const picked = [...(e.target.files ?? [])]
            e.target.value = ''
            void add(picked, false)
          }}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          hidden
          {...({ webkitdirectory: '' } as object)}
          onChange={(e) => {
            const picked = [...(e.target.files ?? [])]
            e.target.value = ''
            void add(picked, true)
          }}
        />
      </Field>
      <SliderField
        label="Tempo de cada foto"
        value={step.seconds}
        min={SLIDE_SECONDS.min}
        max={SLIDE_SECONDS.max}
        step={1}
        format={formatSeconds}
        onChange={(seconds) => patchNow(cueId, (s) => (s.kind === 'slideshow' ? { ...s, seconds } : null))}
      />
    </>
  )
}

function SlideItem({ id, number, onRemove }: { id: string; number: number; onRemove: () => void }) {
  const sortable = useSortable({ id })
  const name = useProjectStore((s) => s.assets[id]?.name)
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
      className={`flex items-center gap-2 rounded bg-panel-2 px-1.5 py-1 ${sortable.isDragging ? 'z-10 opacity-90 shadow-xl shadow-black/60' : ''}`}
    >
      <button
        type="button"
        ref={sortable.setActivatorNodeRef}
        {...sortable.attributes}
        {...sortable.listeners}
        aria-label={`Arrastar a foto ${number} para outra posição`}
        className="cursor-grab touch-none rounded p-0.5 text-faint hover:text-ink active:cursor-grabbing"
      >
        <GripVertical size={16} aria-hidden />
      </button>
      <span className="w-6 text-right font-mono text-sm tabular-nums text-faint">{number}</span>
      <PhotoThumb assetId={id} className="h-9 w-14" />
      <span className="min-w-0 flex-1 truncate text-sm">{name ?? 'Foto não encontrada'}</span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Tirar a foto ${number} da sequência`}
        className="rounded p-1 text-dim hover:bg-stop/20 hover:text-stop"
      >
        <X size={15} aria-hidden />
      </button>
    </li>
  )
}
