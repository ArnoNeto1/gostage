import { DatabaseBackup, FolderCheck, FolderOpen, FolderSync, LoaderCircle, PowerOff, Save } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { KEEP_DAYS } from '../../backup/autoCopyFiles'
import { describeAutoCopy, isStale, type AutoCopyView } from '../../backup/autoCopyRules'
import {
  backupNow,
  chooseBackupFolder,
  disableAutoBackup,
  reauthorizeBackupFolder,
  refreshBackupAccess,
  useAutoBackup,
} from '../../services/autoBackup'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { TextButton } from '../common/buttons'

const PILL: Record<AutoCopyView['tone'], string> = {
  ok: 'bg-go/15 text-go',
  warn: 'bg-warn/15 text-warn',
  bad: 'bg-stop/15 text-stop',
  off: 'bg-panel-2 text-dim',
}

/**
 * Cópia automática numa pasta (janela Eventos): pasta escolhida, estado claro e as ações. Erros
 * aparecem aqui como estado (e no aviso discreto do cabeçalho), não como uma chuva de avisos.
 */
export function AutoBackupSection() {
  const access = useAutoBackup((s) => s.access)
  const folderName = useAutoBackup((s) => s.folderName)
  const copying = useAutoBackup((s) => s.copying)
  const progress = useAutoBackup((s) => s.progress)
  const error = useAutoBackup((s) => s.error)
  const blocked = useAutoBackup((s) => s.blocked)
  const dueAt = useAutoBackup((s) => s.dueAt)
  const reveal = useAutoBackup((s) => s.reveal)
  const projectId = useProjectStore((s) => s.project?.id ?? null)
  const updatedAt = useProjectStore((s) => s.project?.updatedAt ?? 0)
  const record = useAutoBackup((s) => (projectId ? (s.log[projectId] ?? null) : null))
  // Copiar pesa no disco: com som tocando (prévia incluída), a cópia espera o silêncio.
  const playing = usePlaybackStore((s) => s.engine.activeCount > 0)
  const ref = useRef<HTMLElement>(null)

  // A permissão da pasta pode ter mudado (configurações do site): confere ao abrir.
  useEffect(() => {
    void refreshBackupAccess()
  }, [])

  // Veio do aviso do cabeçalho: rola até a seção (depois de a janela pôr o foco nela mesma).
  useEffect(() => {
    if (!reveal) return
    const id = requestAnimationFrame(() => {
      ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      ref.current?.focus({ preventScroll: true })
      useAutoBackup.setState({ reveal: false })
    })
    return () => cancelAnimationFrame(id)
  }, [reveal])

  const view = describeAutoCopy({
    access,
    copying,
    progress,
    error,
    blocked,
    dueAt,
    record,
    stale: projectId !== null && isStale(record, updatedAt),
    now: Date.now(),
  })
  const configured = access === 'granted' || access === 'prompt' || access === 'denied'

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby="copia-automatica"
      className="flex flex-col gap-2.5 rounded-lg border border-line bg-base/40 p-3 outline-none focus-visible:ring-2 focus-visible:ring-select"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <DatabaseBackup size={18} className="text-dim" aria-hidden />
        <h3 id="copia-automatica" className="font-display text-xl font-semibold">
          Cópia automática
        </h3>
        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${PILL[view.tone]}`}>{view.label}</span>
        {folderName && configured && (
          <span className="min-w-0 truncate text-sm text-dim">
            Pasta: <span className="font-semibold text-ink">{folderName}</span>
          </span>
        )}
      </div>

      <p role="status" className="flex items-center gap-2 text-sm">
        {copying && <LoaderCircle size={15} className="shrink-0 text-dim motion-safe:animate-spin" aria-hidden />}
        {view.text}
      </p>

      <div className="flex flex-wrap gap-2">
        {access === 'none' && (
          <TextButton tone="go" icon={<FolderOpen size={16} aria-hidden />} onClick={() => void chooseBackupFolder()}>
            Escolher pasta
          </TextButton>
        )}
        {access === 'prompt' && (
          <TextButton tone="go" icon={<FolderCheck size={16} aria-hidden />} onClick={() => void reauthorizeBackupFolder()}>
            Reautorizar a pasta
          </TextButton>
        )}
        {access === 'granted' && (
          <TextButton
            tone="go"
            icon={<Save size={16} aria-hidden />}
            disabled={playing || copying || projectId === null}
            title={playing ? 'Espere o som parar: a cópia não roda com som tocando' : 'Copia o evento aberto para a pasta agora'}
            onClick={backupNow}
          >
            Fazer cópia agora
          </TextButton>
        )}
        {configured && (
          <>
            <TextButton icon={<FolderSync size={16} aria-hidden />} onClick={() => void chooseBackupFolder()}>
              Trocar pasta
            </TextButton>
            <TextButton
              icon={<PowerOff size={16} aria-hidden />}
              title="Para de copiar. As cópias que já estão na pasta ficam."
              onClick={() => void disableAutoBackup()}
            >
              Desligar
            </TextButton>
          </>
        )}
      </div>

      {access !== 'unsupported' && (
        <p className="text-xs text-faint">
          Uma cópia por evento por dia (o arquivo do dia é atualizado), guardando os {KEEP_DAYS} dias mais recentes. Só copia
          no modo edição, com tudo em silêncio. Da pasta, só as cópias antigas deste evento são apagadas.
        </p>
      )}
    </section>
  )
}
