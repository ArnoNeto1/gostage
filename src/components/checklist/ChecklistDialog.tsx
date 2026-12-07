import { CircleCheck, CircleX, Info, ListChecks, Lock, TriangleExclamationPoint } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { buildChecklist, checklistSummary, type CheckActionKind, type CheckItem, type CheckTone } from '../../app/checklist'
import { AudioEngine } from '../../audio/AudioEngine'
import { requestPersistentStorage } from '../../persistence/storage'
import { backupNow, reauthorizeBackupFolder, refreshBackupAccess } from '../../services/autoBackup'
import { activateAudio } from '../../services/session'
import { wakeLock } from '../../services/wakeLock'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'
import { useChecklistInput } from './useChecklistInput'

const TONE: Record<CheckTone, { icon: ReactNode; label: string }> = {
  ok: { icon: <CircleCheck size={20} className="text-go" aria-hidden />, label: 'ok' },
  warn: { icon: <TriangleExclamationPoint size={20} className="text-warn" aria-hidden />, label: 'atenção' },
  bad: { icon: <CircleX size={20} className="text-stop" aria-hidden />, label: 'problema' },
  info: { icon: <Info size={20} className="text-dim" aria-hidden />, label: 'informação' },
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Botão do cabeçalho (modo edição). A checagem nunca abre sozinha. */
export function ChecklistButton() {
  const live = useUiStore((s) => s.mode === 'live')
  if (live) return null
  return (
    <TextButton
      icon={<ListChecks size={16} aria-hidden />}
      title="Checar antes do evento: áudio, saídas, roteiro, efeitos, cópia de segurança e mais antes de entrar no ao vivo"
      compactBelow="full"
      onClick={() => useUiStore.getState().openDialog('checklist')}
    >
      Checar antes do evento
    </TextButton>
  )
}

/**
 * Checagem antes do evento: cada item com ✓, ⚠ ou ✗, uma frase clara e, quando dá, uma ação rápida.
 * Reavalia enquanto está aberta. Nunca abre sozinha e nunca impede a entrada no ao vivo.
 */
export function ChecklistDialog() {
  const open = useUiStore((s) => s.dialog === 'checklist')
  return open ? <ChecklistBody /> : null
}

function ChecklistBody() {
  const close = useUiStore((s) => s.closeDialog)
  const { input, refreshStorage } = useChecklistInput()
  const items = buildChecklist(input)
  const summary = checklistSummary(items)
  const summaryTone = summary.attention === 0 ? 'text-go' : items.some((item) => item.tone === 'bad') ? 'text-stop' : 'text-warn'

  // A permissão da pasta pode ter mudado (configurações do site): confere ao abrir.
  useEffect(() => {
    void refreshBackupAccess()
  }, [])

  const run = (action: CheckActionKind): void => {
    const ui = useUiStore.getState()
    switch (action.kind) {
      case 'activateAudio':
        activateAudio().catch((err: unknown) => ui.pushToast('error', `Não foi possível ativar o áudio: ${errorText(err)}`))
        break
      case 'resumeAudio':
        void AudioEngine.get().resume()
        break
      case 'openSettings':
        ui.closeDialog()
        ui.setSettingsOpen(true)
        break
      case 'openCue':
        ui.closeDialog()
        ui.openEditor(action.cueId)
        break
      case 'openPad': {
        const pad = useProjectStore.getState().project?.pads.find((p) => p.id === action.padId)
        ui.closeDialog()
        if (pad) ui.setPadBank(pad.bank)
        ui.openPadEditor(action.padId)
        break
      }
      case 'backupNow':
        backupNow()
        break
      case 'reauthorizeFolder':
        void reauthorizeBackupFolder()
        break
      case 'openEvents':
        ui.openDialog('events')
        break
      case 'keepScreenOn':
        void wakeLock.enable()
        break
      case 'requestStorage':
        void requestPersistentStorage().then((status) => {
          ui.setStorage(status)
          refreshStorage()
        })
        break
      case 'openKeys':
        ui.openDialog('keys')
        break
    }
  }

  return (
    <Modal
      title="Checar antes do evento"
      onClose={close}
      scrollBody
      footer={
        <>
          <p role="status" className={`font-display text-xl font-semibold ${summaryTone}`}>
            {summary.text}
          </p>
          <button
            type="button"
            onClick={() => useUiStore.getState().setMode('live')}
            className="flex h-11 items-center gap-2 rounded-lg bg-ink px-5 font-display text-lg font-semibold tracking-wide text-base hover:brightness-110"
          >
            <Lock size={18} aria-hidden />
            Entrar no ao vivo
          </button>
        </>
      }
    >
      <ul className="flex flex-col divide-y divide-line">
        {items.map((item) => (
          <CheckRow key={item.id} item={item} onAction={run} />
        ))}
      </ul>
    </Modal>
  )
}

function CheckRow({ item, onAction }: { item: CheckItem; onAction: (action: CheckActionKind) => void }) {
  const tone = TONE[item.tone]
  const action = item.action
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5 first:pt-0 last:pb-0">
      <span className="mt-0.5 shrink-0">{tone.icon}</span>
      <div className="min-w-48 flex-1">
        <p className="text-sm font-semibold text-dim">
          {item.title}
          <span className="sr-only"> ({tone.label})</span>
        </p>
        <p className="leading-snug">{item.text}</p>
        {item.detail && <p className="mt-0.5 text-xs text-dim">{item.detail}</p>}
      </div>
      {action && (
        <div className="ml-8 shrink-0 sm:ml-0">
          <TextButton tone={item.tone === 'bad' ? 'stop' : item.tone === 'warn' ? 'warn' : 'neutral'} onClick={() => onAction(action.run)}>
            {action.label}
          </TextButton>
        </div>
      )}
    </li>
  )
}
