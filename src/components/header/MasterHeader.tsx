import { FolderOpen, FolderX, HardDrive, Keyboard, Monitor, MonitorOff, Save, Speaker, Volume2 } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { autoCopyProblem } from '../../backup/autoCopyRules'
import { formatClock } from '../../lib/time'
import { openAutoBackupSection, useAutoBackup } from '../../services/autoBackup'
import { wakeLock } from '../../services/wakeLock'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { ChecklistButton } from '../checklist/ChecklistDialog'
import { IconButton } from '../common/buttons'
import { GoButton } from '../cues/GoButton'
import { MarkedBar } from '../cues/MarkedBar'
import { ModeSwitch } from './ModeSwitch'
import { SettingsPopover } from './SettingsPopover'
import { TransportControls } from './TransportControls'
import { VuMeter } from './VuMeter'

/** Barra de controle master: evento, estado, master, VU e relógio em cima; modo, TOCAR e emergências embaixo. */
export function MasterHeader() {
  return (
    <header className="shrink-0 border-b border-line bg-panel">
      {/* Em telas estreitas a marca some e as peças encolhem; abaixo de ~1040 px a linha quebra em
          vez de sobrepor o medidor ao relógio. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-2 xl:gap-x-4">
        <div className="flex min-w-0 shrink-0 items-center gap-3">
          <span className="hidden font-display text-2xl font-bold tracking-tight min-[1366px]:inline">GoStage</span>
          <span aria-hidden className="hidden h-5 w-px bg-line-strong min-[1366px]:block" />
          <EventName />
          <EventsButton />
        </div>
        <StatusStrip />
        <MasterFader />
        <VuMeter />
        <Clock />
        <SettingsPopover />
      </div>
      {/* Os botões do ao vivo numa fileira: TOCAR (e o Tocar juntas) junto dos de emergência, a pedido do usuário.
          Cabe numa linha a partir de ~1536 px; abaixo disso, os de emergência passam para uma 2ª fileira inteiros. */}
      <div className="flex flex-wrap items-center gap-2 px-4 pt-2 pb-3">
        <ModeSwitch />
        <div className="flex min-w-[28rem] flex-1 items-stretch gap-2">
          <GoButton />
          <MarkedBar />
        </div>
        {/* Os de emergência e os da direita quebram juntos: nunca sobra um botão sozinho na 2ª fileira. */}
        <div className="flex items-center gap-2">
          <TransportControls />
          <ChecklistButton />
          <IconButton label="Atalhos e travas de segurança (F1)" onClick={() => useUiStore.getState().openDialog('shortcuts')}>
            <Keyboard size={18} aria-hidden />
          </IconButton>
        </div>
      </div>
    </header>
  )
}

function EventsButton() {
  const live = useUiStore((s) => s.mode === 'live')
  if (live) return null
  return (
    <IconButton label="Eventos: abrir, criar, exportar e importar" onClick={() => useUiStore.getState().openDialog('events')}>
      <FolderOpen size={18} aria-hidden />
    </IconButton>
  )
}

function EventName() {
  const name = useProjectStore((s) => s.project?.name ?? '')
  const rename = useProjectStore((s) => s.renameProject)
  const live = useUiStore((s) => s.mode === 'live')
  if (live) return <span className="truncate font-display text-xl font-medium text-dim">{name}</span>
  return (
    <input
      aria-label="Nome do evento"
      value={name}
      onChange={(event) => rename(event.target.value)}
      className="w-40 min-w-0 truncate rounded-md border border-transparent bg-transparent px-1.5 py-0.5 font-display text-xl font-medium text-dim hover:border-line focus:border-select focus:text-ink xl:w-52"
    />
  )
}

function Clock() {
  const ref = useRef<HTMLTimeElement>(null)
  useEffect(() => {
    const tick = (): void => {
      if (ref.current) ref.current.textContent = formatClock(new Date())
    }
    tick()
    const id = window.setInterval(tick, 250)
    return () => window.clearInterval(id)
  }, [])
  return <time ref={ref} aria-label="Hora atual" className="font-mono text-2xl font-bold tabular-nums tracking-tight xl:text-3xl" />
}

function MasterFader() {
  const volume = useProjectStore((s) => s.project?.settings.masterVolume ?? 1)
  const update = useProjectStore((s) => s.updateSettings)
  const db = volume > 0 ? 20 * Math.log10(volume) : Number.NEGATIVE_INFINITY
  return (
    <label className="flex shrink-0 items-center gap-3">
      <span className="font-display text-[1rem] font-semibold text-dim">Geral</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={volume}
        aria-label="Volume geral"
        onChange={(event) => update({ masterVolume: Number(event.target.value) })}
        className="w-20 xl:w-24"
      />
      <span className="w-16 text-right font-mono text-sm tabular-nums">
        {Number.isFinite(db) ? `${db.toFixed(1)} dB` : '−∞ dB'}
      </span>
    </label>
  )
}

type Tone = 'ok' | 'warn' | 'bad'

const TONE_CLASS: Record<Tone, string> = {
  ok: 'text-dim',
  warn: 'text-warn',
  bad: 'bg-stop/15 text-stop ring-1 ring-stop/50',
}

interface StatusProps {
  tone: Tone
  icon: ReactNode
  /** Texto do estado. OK e atenção aparecem só como ícone (o texto vira dica); problema grave mostra o texto. */
  children: ReactNode
  label: string
  title?: string
  onClick?: () => void
}

function Status({ tone, icon, children, label, title, onClick }: StatusProps) {
  const quiet = tone !== 'bad'
  const className = `flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium ${TONE_CLASS[tone]}`
  const content = (
    <>
      {icon}
      {quiet ? <span className="sr-only">{children}</span> : children}
    </>
  )
  const hint = title ? `${label}. ${title}` : label
  if (onClick) {
    return (
      <button type="button" aria-label={label} title={hint} onClick={onClick} className={`${className} hover:underline`}>
        {content}
      </button>
    )
  }
  return (
    <span title={hint} className={className}>
      {content}
    </span>
  )
}

function StatusStrip() {
  const contextState = usePlaybackStore((s) => s.engine.contextState)
  const output = usePlaybackStore((s) => s.engine.output)
  const saveStatus = useProjectStore((s) => s.saveStatus)
  const storage = useUiStore((s) => s.storage)
  const wake = useSyncExternalStore(
    (onChange) => wakeLock.subscribe(onChange),
    () => wakeLock.getStatus(),
  )
  const outputLabel = output.devices.find((d) => d.deviceId === output.deviceId)?.label ?? 'Saída padrão'

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-0.5">
      {contextState === 'running' ? (
        <Status tone="ok" label="Áudio ativo" icon={<Speaker size={16} aria-hidden />}>
          Áudio ativo
        </Status>
      ) : contextState === 'inactive' ? (
        <Status tone="warn" label="Áudio desligado" icon={<Speaker size={16} aria-hidden />}>
          Áudio desligado
        </Status>
      ) : (
        <Status
          tone="bad"
          label="Áudio suspenso, clique para retomar"
          icon={<Speaker size={16} aria-hidden />}
          onClick={() => void AudioEngine.get().resume()}
        >
          Áudio suspenso
        </Status>
      )}
      {output.missing ? (
        <Status
          tone="bad"
          label="Saída desconectada"
          title="A saída escolhida sumiu; o som foi para a saída padrão"
          icon={<Volume2 size={16} aria-hidden />}
        >
          Saída desconectada
        </Status>
      ) : (
        <Status tone="ok" label={`Saída: ${outputLabel}`} icon={<Volume2 size={16} aria-hidden />}>
          {outputLabel}
        </Status>
      )}
      {wake === 'active' ? (
        <Status tone="ok" label="Tela sempre acesa" icon={<Monitor size={16} aria-hidden />}>
          Tela sempre acesa
        </Status>
      ) : (
        <Status
          tone="warn"
          label="Tela pode apagar"
          title="A tela pode apagar durante o evento. Ative o áudio ou desligue a economia de energia do notebook."
          icon={<MonitorOff size={16} aria-hidden />}
        >
          Tela pode apagar
        </Status>
      )}
      {saveStatus === 'error' ? (
        <Status
          tone="bad"
          label="Erro ao salvar"
          title="O navegador recusou a gravação no banco local"
          icon={<Save size={16} aria-hidden />}
        >
          Erro ao salvar
        </Status>
      ) : (
        <Status tone="ok" label={saveStatus === 'pending' ? 'Salvando' : 'Evento salvo'} icon={<Save size={16} aria-hidden />}>
          {saveStatus === 'pending' ? 'Salvando' : 'Evento salvo'}
        </Status>
      )}
      {storage && !storage.persisted && (
        <Status
          tone="warn"
          label="Armazenamento não garantido"
          title="Sem armazenamento persistente, o navegador pode apagar os áudios se o disco ficar cheio."
          icon={<HardDrive size={16} aria-hidden />}
        >
          Armazenamento não garantido
        </Status>
      )}
      <AutoBackupStatus />
    </div>
  )
}

/** Cópia automática ligada mas falhando ou sem permissão: aviso discreto que abre a seção dela em Eventos. */
function AutoBackupStatus() {
  const problem = useAutoBackup((s) => autoCopyProblem(s.access, s.error))
  const live = useUiStore((s) => s.mode === 'live')
  if (!problem || live) return null
  return (
    <Status
      tone="warn"
      label="Cópia automática com problema"
      title={`${problem} Clique para ver.`}
      icon={<FolderX size={16} aria-hidden />}
      onClick={openAutoBackupSection}
    >
      Cópia automática com problema
    </Status>
  )
}
