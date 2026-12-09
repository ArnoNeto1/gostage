import { FolderOpen } from 'lucide-react'
import { useProjectStore } from '../store/projectStore'
import { useUiStore } from '../store/uiStore'
import { ActivationOverlay } from './ActivationOverlay'
import { ChecklistDialog } from './checklist/ChecklistDialog'
import { TextButton } from './common/buttons'
import { CueEditor } from './cues/CueEditor'
import { StepEditor } from './cues/StepEditor'
import { CueListPanel } from './cues/CueListPanel'
import { SequenceDialog } from './cues/SequenceDialog'
import { EcadDialog } from './ecad/EcadDialog'
import { ProjectorDialog } from './header/ProjectorDialog'
import { RemoteDialog } from './header/RemoteDialog'
import { EventsDialog } from './events/EventsDialog'
import { MasterHeader } from './header/MasterHeader'
import { KeymapDialog } from './help/KeymapDialog'
import { ShortcutsDialog } from './help/ShortcutsDialog'
import { InputChannelDialog } from './inputs/InputChannelDialog'
import { InputsPanel } from './inputs/InputsPanel'
import { LibraryDialog } from './library/LibraryDialog'
import { NowPlaying } from './monitor/NowPlaying'
import { PadBoard } from './pads/PadBoard'
import { PadEditor } from './pads/PadEditor'
import { PrintDialog } from './print/PrintDialog'
import { StemSeparationDialog } from './separation/StemSeparationDialog'
import { Toasts } from './Toasts'

/** Console de operação: barra master no topo, roteiro à esquerda, "Tocando agora" e pads à direita. */
export function AppShell() {
  const status = useProjectStore((s) => s.status)
  const error = useProjectStore((s) => s.error)

  return (
    <div className="flex h-full flex-col">
      <MasterHeader />
      <main className="grid min-h-0 flex-1 gap-3 p-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(320px,1fr)]">
        {status === 'error' ? (
          <section className="flex flex-col items-start gap-3 rounded-xl border border-stop/60 bg-stop/10 p-6">
            <h2 className="font-display text-2xl font-semibold text-stop">O evento não abriu</h2>
            <p className="text-dim">{error}</p>
            <TextButton
              icon={<FolderOpen size={16} aria-hidden />}
              onClick={() => useUiStore.getState().openDialog('events')}
            >
              Ver eventos
            </TextButton>
          </section>
        ) : (
          <CueListPanel />
        )}
        <div className="flex min-h-0 flex-col gap-3">
          <NowPlaying />
          <InputsPanel />
          <PadBoard />
        </div>
      </main>
      <CueEditor />
      <StepEditor />
      <PadEditor />
      {/* Depois do editor do efeito: a biblioteca abre por cima dele. */}
      <LibraryDialog />
      <EventsDialog />
      <ShortcutsDialog />
      <KeymapDialog />
      <PrintDialog />
      <EcadDialog />
      <RemoteDialog />
      <ProjectorDialog />
      <ChecklistDialog />
      <SequenceDialog />
      <StemSeparationDialog />
      <InputChannelDialog />
      <Toasts />
      <ActivationOverlay />
    </div>
  )
}
