import { Download, FolderOpen, LoaderCircle, Plus, Sparkles, Trash, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import * as controller from '../../app/controller'
import { demoReadyMessage } from '../../app/keymapText'
import { chooseSaveTarget, prepareBackup } from '../../backup/exportZip'
import { BackupError, backupFileName, uniqueName } from '../../backup/format'
import { importProjectZip } from '../../backup/importZip'
import { createDemoEvent } from '../../demo/demoProject'
import type { ProjectSummary } from '../../domain/types'
import { flushAutosave } from '../../persistence/autosave'
import { recordBackup } from '../../services/autoBackup'
import {
  createAndOpenProject,
  deleteProjectById,
  openProject,
  refreshProjectList,
  restoreLastSession,
} from '../../services/projectService'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore, type ToastLevel } from '../../store/uiStore'
import { ConfirmButton, TextButton } from '../common/buttons'
import { textInputClass } from '../common/fields'
import { Modal } from '../common/Modal'
import { EcadButton } from '../ecad/EcadButton'
import { AutoBackupSection } from './AutoBackupSection'

type Progress = (message: string) => void

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const toast = (level: ToastLevel, message: string): void => useUiStore.getState().pushToast(level, message)
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const formatEdited = (ms: number): string =>
  new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/**
 * Gestão de eventos: abrir, criar, apagar, exportar .gostage.zip, importar (também as .stagecue.zip de
 * até a 0.4.0) e a demo. Só no modo edição.
 */
export function EventsDialog() {
  const open = useUiStore((s) => s.dialog === 'events')
  return open ? <EventsDialogBody /> : null
}

function EventsDialogBody() {
  const close = useUiStore((s) => s.closeDialog)
  const projects = useProjectStore((s) => s.projects)
  const currentId = useProjectStore((s) => s.project?.id ?? null)
  // Trocar de evento para o som, e montar/ler um backup pesa no navegador: tudo isso espera o silêncio.
  const playing = usePlaybackStore((s) => s.engine.activeCount > 0)
  const [busy, setBusy] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const locked = busy !== null || playing

  // Contagens em dia: grava o que estiver pendente no evento aberto e relê a lista.
  useEffect(() => {
    void flushAutosave().then(refreshProjectList)
  }, [])

  const run = async (first: string, task: (progress: Progress) => Promise<void>): Promise<void> => {
    setBusy(first)
    try {
      await task(setBusy)
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const createEvent = (): void => {
    if (locked) return
    const name = uniqueName(newName.trim() || 'Novo evento', projects.map((p) => p.name))
    void run('Criando o evento…', async () => {
      await createAndOpenProject(name)
      close()
    })
  }

  const openEvent = (id: string): void => {
    void run('Abrindo…', async () => {
      if (await openProject(id)) close()
    })
  }

  const exportEvent = async (summary: ProjectSummary): Promise<void> => {
    // O seletor de arquivo precisa vir logo depois do clique, antes de qualquer espera.
    const target = await chooseSaveTarget(backupFileName(summary.name))
    if (!target) return
    await run('Preparando a cópia de segurança…', async (progress) => {
      const bundle = await prepareBackup(summary.id, { onProgress: progress })
      if (!bundle) throw new BackupError('Evento não encontrado.')
      let lastPercent = -1
      progress('Salvando o arquivo…')
      await target.save(bundle, (fraction) => {
        const percent = Math.floor(fraction * 100)
        if (percent === lastPercent) return
        lastPercent = percent
        progress(`Salvando o arquivo… ${percent}%`)
      })
      // A checagem antes do evento e a cópia automática contam esta cópia; a de download, não como
      // cópia em dia (nada confirma que o arquivo foi salvo).
      void recordBackup(summary.id, {
        at: Date.now(),
        fileName: target.fileName,
        projectUpdatedAt: bundle.project.updatedAt,
        kind: target.recordKind,
      })
      toast('info', `Cópia salva: ${target.description}`)
    })
  }

  const importBackup = (file: File): void => {
    void run('Abrindo a cópia…', async (progress) => {
      const result = await importProjectZip(file, progress)
      await refreshProjectList()
      setHighlight(result.project.id)
      toast('info', `Importado como "${result.project.name}" (${count(result.audioCount, 'áudio', 'áudios')}).`)
      if (result.missingAudio > 0) {
        const items = count(result.missingAudio, 'item ficou', 'itens ficaram')
        toast('warning', `${items} sem áudio: o arquivo não estava na cópia.`)
      }
    })
  }

  const loadDemo = (): void => {
    void run('Preparando a demonstração…', async (progress) => {
      await createDemoEvent(progress)
      close()
      toast('info', demoReadyMessage(useKeymapStore.getState().map))
    })
  }

  const deleteEvent = (summary: ProjectSummary): void => {
    void run('Apagando…', async () => {
      const wasOpen = summary.id === currentId
      await deleteProjectById(summary.id)
      if (wasOpen) await restoreLastSession()
      toast('info', `"${summary.name}" foi apagado.`)
    })
  }

  return (
    <Modal
      title="Eventos"
      onClose={close}
      footer={
        <p className="text-sm text-faint">
          Exportar salva uma cópia de segurança (.gostage.zip) com roteiro, efeitos, ajustes e os áudios usados.
          Importar sempre cria um evento novo, sem mexer nos que já existem.
        </p>
      }
    >
      <div className="flex flex-col gap-4">
        {playing && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2">
            <p className="min-w-0 flex-1 text-sm text-warn">
              Tem som tocando. Trocar de evento cortaria o som, então tudo aqui espera o silêncio.
            </p>
            <TextButton tone="warn" onClick={controller.fadeAll}>
              Abaixar e parar tudo
            </TextButton>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <form
            className="flex min-w-64 flex-1 gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              createEvent()
            }}
          >
            <input
              aria-label="Nome do novo evento"
              placeholder="Nome do novo evento"
              maxLength={200}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              className={textInputClass}
            />
            <TextButton tone="go" icon={<Plus size={16} aria-hidden />} disabled={locked} onClick={createEvent}>
              Criar
            </TextButton>
          </form>
          <TextButton icon={<Upload size={16} aria-hidden />} disabled={locked} onClick={() => fileRef.current?.click()}>
            Importar cópia
          </TextButton>
          <TextButton icon={<Sparkles size={16} aria-hidden />} disabled={locked} onClick={loadDemo}>
            Carregar evento de demonstração
          </TextButton>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) importBackup(file)
            }}
          />
        </div>

        {busy !== null && (
          <p role="status" className="flex items-center gap-2 text-sm font-semibold text-warn">
            <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden />
            {busy}
          </p>
        )}

        <ul className="flex max-h-[55vh] flex-col gap-1 overflow-y-auto">
          {projects.map((summary) => {
            const isOpen = summary.id === currentId
            return (
              <li
                key={summary.id}
                className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3 py-2.5 ${
                  summary.id === highlight ? 'border-select/70 bg-select/10' : 'border-transparent'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2">
                    <span className="truncate font-display text-xl font-semibold">{summary.name}</span>
                    {isOpen && (
                      <span className="shrink-0 rounded bg-go/15 px-1.5 py-0.5 text-xs font-semibold text-go">Aberto</span>
                    )}
                  </p>
                  <p className="text-sm text-dim">
                    {count(summary.cueCount, 'faixa', 'faixas')}, {count(summary.padCount, 'efeito', 'efeitos')}. Editado em{' '}
                    {formatEdited(summary.updatedAt)}.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {!isOpen && (
                    <TextButton icon={<FolderOpen size={16} aria-hidden />} disabled={locked} onClick={() => openEvent(summary.id)}>
                      Abrir
                    </TextButton>
                  )}
                  {isOpen && <EcadButton />}
                  <TextButton
                    icon={<Download size={16} aria-hidden />}
                    disabled={locked}
                    title="Salvar uma cópia de segurança .gostage.zip (pendrive, outro computador)"
                    onClick={() => void exportEvent(summary)}
                  >
                    Exportar
                  </TextButton>
                  <ConfirmButton
                    iconOnly
                    icon={<Trash size={16} aria-hidden />}
                    label={`Apagar "${summary.name}"`}
                    confirmLabel="Apagar de vez?"
                    disabled={locked}
                    onConfirm={() => deleteEvent(summary)}
                  />
                </div>
              </li>
            )
          })}
        </ul>

        <AutoBackupSection />
      </div>
    </Modal>
  )
}
