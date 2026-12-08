import { Headphones, LoaderCircle, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { assignLibrarySound, libraryCueToast, libraryPreviewId, previewLibrarySound, releaseLibrary, stopLibraryPreview } from '../../app/libraryActions'
import { padHotkey } from '../../domain/defaults'
import { libraryGroupsFor, soundCredit, type LibrarySound } from '../../library/catalog'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore, type LibraryTarget } from '../../store/uiStore'
import { formatSeconds } from '../common/fields'
import { Modal } from '../common/Modal'
import { PreviewNote } from '../waveform/TrimSection'

/** Os sons de cada destino: aberta pelo roteiro, a janela não mostra a passagem de som (fica na mesa). */
const GROUPS = { pad: libraryGroupsFor('pad'), cue: libraryGroupsFor('cue') }

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const rowButton =
  'flex h-9 w-[6.75rem] shrink-0 items-center justify-center gap-1.5 rounded-md border px-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35'
const LISTEN = `${rowButton} border-line bg-panel text-ink hover:border-line-strong`
const STOP = `${rowButton} border-stop/50 bg-stop/10 text-stop hover:bg-stop/20`
const USE = `${rowButton} border-select/70 bg-select/20 text-ink hover:bg-select/30`

/** Biblioteca de efeitos: sons prontos com prévia e "Usar". */
export function LibraryDialog() {
  const target = useUiStore((s) => s.library)
  // Outro destino é outra janela: o "Usar" que a anterior ainda gravava fica abandonado.
  return target ? <LibraryWindow key={target.kind === 'pad' ? `${target.bank}${target.slot}` : 'cue'} target={target} /> : null
}

const closeLibrary = (): void => useUiStore.getState().closeLibrary()

/**
 * Depois de "Usar" num slot vazio da mesa, o foco vai para o lápis do efeito que nasceu ali (o botão
 * que abriu a janela sumiu); não para o próprio efeito, que tocaria com Enter. Aberta pelo editor do
 * efeito, o foco volta para o editor, como em toda janela.
 */
function focusPadEdit(bank: string, slot: number): void {
  if (useUiStore.getState().editingPadId !== null) return
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-pad-edit="${bank}${slot}"]`)?.focus())
}

function LibraryWindow({ target }: { target: LibraryTarget }) {
  const hasProject = useProjectStore((s) => s.project !== null)
  /** Som cuja prévia está sendo preparada (gerando ou lendo o arquivo). */
  const [preparing, setPreparing] = useState<string | null>(null)
  /** Som sendo gravado no evento ("Usar"): enquanto isso, nenhum outro "Usar". */
  const [using, setUsing] = useState<string | null>(null)
  /** Cancela o "Usar" em andamento quando a janela fecha. */
  const abortRef = useRef<AbortController | null>(null)
  const where = target.kind === 'pad' ? `no efeito ${target.bank}${padHotkey(target.slot)}` : 'no fim do roteiro'

  // Ao fechar (Usar, Fechar, Esc): para a prévia e solta a memória dos sons gerados.
  useEffect(() => releaseLibrary, [])
  // Fechou (Esc, X, Fechar, outra janela) no meio de um "Usar": ele desiste sem pôr o som.
  useEffect(() => {
    const controller = new AbortController()
    abortRef.current = controller
    return () => controller.abort()
  }, [])
  // Evento fechado com a janela aberta: não há onde pôr o som.
  useEffect(() => {
    if (!hasProject) closeLibrary()
  }, [hasProject])

  const preview = (sound: LibrarySound): void => {
    setPreparing(sound.id)
    previewLibrarySound(sound)
      .catch((err: unknown) => useUiStore.getState().pushToast('error', errorText(err)))
      .finally(() => setPreparing((now) => (now === sound.id ? null : now)))
  }

  const use = async (sound: LibrarySound): Promise<void> => {
    const signal = abortRef.current?.signal
    if (using !== null || !signal || signal.aborted) return
    setUsing(sound.id)
    try {
      const result = await assignLibrarySound(sound, target, signal)
      // A janela já fechou: nada de fechar a que estiver aberta agora, mexer no foco ou avisar.
      if (signal.aborted) return
      closeLibrary()
      const project = useProjectStore.getState().project
      if (result.kind === 'cue') {
        useUiStore.getState().pushToast('info', project ? libraryCueToast(sound.name, project, result.cue.listId) : `“${sound.name}” entrou no fim do roteiro.`)
      }
      else focusPadEdit(result.pad.bank, result.pad.slot)
    } catch (err) {
      if (signal.aborted) return
      useUiStore.getState().pushToast('error', errorText(err))
      setUsing(null)
    }
  }

  return (
    <Modal
      title="Biblioteca de efeitos"
      size="lg"
      scrollBody
      onClose={closeLibrary}
      footer={
        <>
          <PreviewNote />
          <button
            type="button"
            onClick={closeLibrary}
            className="h-10 shrink-0 rounded-md border border-line px-5 font-semibold text-ink hover:border-line-strong"
          >
            Fechar
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-dim">
        Sons prontos, que tocam sem internet. “Usar” grava o som no evento (ele vai junto nas cópias de segurança) e o põe{' '}
        {where}, com o nome dele. Dá para desfazer.
        {target.kind === 'cue' && ' A passagem de som fica na mesa de efeitos.'}
      </p>
      <div className="flex flex-col gap-4">
        {GROUPS[target.kind].map(({ category, sounds }) => (
          <section key={category.id} aria-labelledby={`biblioteca-${category.id}`}>
            <h3 id={`biblioteca-${category.id}`} className="font-display text-lg font-semibold text-dim">
              {category.label}
            </h3>
            <ul className="divide-y divide-line">
              {sounds.map((sound) => (
                <SoundRow
                  key={sound.id}
                  sound={sound}
                  where={where}
                  preparing={preparing === sound.id}
                  using={using}
                  onPreview={() => preview(sound)}
                  onUse={() => void use(sound)}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  )
}

interface SoundRowProps {
  sound: LibrarySound
  /** "no efeito A1" / "no fim do roteiro": completa o nome do botão Usar para quem usa leitor de tela. */
  where: string
  /** A prévia deste som está sendo preparada. */
  preparing: boolean
  /** Som sendo gravado no evento (`null` = nenhum). */
  using: string | null
  onPreview(): void
  onUse(): void
}

function SoundRow({ sound, where, preparing, using, onPreview, onUse }: SoundRowProps) {
  const previewId = libraryPreviewId(sound)
  const previewing = usePlaybackStore((s) => s.engine.channels.some((ch) => ch.cueId === previewId))
  const saving = using === sound.id
  return (
    <li className="flex items-center gap-3 py-2">
      {previewing ? (
        <button type="button" aria-label={`Parar a prévia de ${sound.name}`} onClick={stopLibraryPreview} className={STOP}>
          <Square size={13} fill="currentColor" aria-hidden />
          Parar
        </button>
      ) : (
        <button type="button" aria-label={`Ouvir ${sound.name}`} onClick={onPreview} className={LISTEN}>
          {preparing ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : <Headphones size={15} aria-hidden />}
          Ouvir
        </button>
      )}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{sound.name}</p>
        <p className="text-xs">
          {sound.hint && <span className="text-dim">{sound.hint} · </span>}
          <span className="text-faint">{soundCredit(sound)}</span>
        </p>
      </div>
      <span className="shrink-0 font-mono text-sm text-dim tabular-nums">{formatSeconds(sound.duration)}</span>
      <button type="button" aria-label={`Usar ${sound.name} ${where}`} disabled={using !== null} onClick={onUse} className={USE}>
        {saving && <LoaderCircle size={15} className="animate-spin" aria-hidden />}
        {saving ? 'Gravando' : 'Usar'}
      </button>
    </li>
  )
}
