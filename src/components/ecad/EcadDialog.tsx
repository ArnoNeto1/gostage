import { FileSpreadsheet, FileText, LoaderCircle, Printer } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { assetIdOf, ecadFileName, fillEmptySongs, songEditFor, songRefs, type SongField, type SongUpdate } from '../../app/ecadActions'
import { buildEcadReport, forms, logDays, missing, type EcadHeader, type EcadLine } from '../../app/ecadReport'
import type { PlayLogEntry } from '../../app/playLog'
import { XLSX_FILE, chooseSaveTarget } from '../../backup/exportZip'
import { brDate, ecadWorkbook } from '../../backup/xlsxWriter'
import { DEFAULT_ECAD } from '../../domain/defaults'
import { getAsset } from '../../persistence/assetRepo'
import { readLog, setEntryExcluded } from '../../services/playLogStore'
import { readSongTags, type SongTags } from '../../services/songTags'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore, type ToastLevel } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Field, textInputClass } from '../common/fields'
import { Modal } from '../common/Modal'
import { printPage } from '../print/printPage'
import { EcadHeaderFields } from './EcadHeaderFields'
import { EcadLinesTable } from './EcadLinesTable'
import { EcadSheetView } from './EcadSheetView'

export const ECAD_LOG_READ_FAILED = 'Não foi possível ler o registro do que tocou.'
const EMPTY_MESSAGE = 'Nada tocou neste evento ainda. As músicas entram aqui quando tocam 10 s ou mais.'

const toast = (level: ToastLevel, message: string): void => useUiStore.getState().pushToast(level, message)

/** Devolve as mudanças de título e autores para as faixas e os efeitos do evento. */
function applyUpdates(updates: readonly SongUpdate[]): void {
  const store = useProjectStore.getState()
  for (const u of updates) {
    if (u.kind === 'cue') store.updateCue(u.id, u.patch)
    else store.updatePad(u.id, u.patch)
  }
}

/** Relatório do ECAD: o que tocou num dia, conferido e pronto para a planilha do formulário ou para o papel. Só no modo edição. */
export function EcadDialog() {
  const open = useUiStore((s) => s.dialog === 'ecad')
  return open ? <EcadDialogBody /> : null
}

function EcadDialogBody() {
  const close = useUiStore((s) => s.closeDialog)
  const project = useProjectStore((s) => s.project)
  const playing = usePlaybackStore((s) => s.engine.activeCount > 0)
  const [log, setLog] = useState<PlayLogEntry[] | null>(null)
  const [day, setDay] = useState('')
  const [evento, setEvento] = useState(project?.name ?? '')
  const [edits, setEdits] = useState<Record<string, { title?: string; authors?: string }>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const projectId = project?.id ?? null

  useEffect(() => {
    if (!projectId) return
    let alive = true
    readLog(projectId)
      .catch(() => {
        toast('error', ECAD_LOG_READ_FAILED)
        return [] as PlayLogEntry[]
      })
      .then((entries) => {
        if (alive) setLog(entries)
      })
    return () => {
      alive = false
    }
  }, [projectId])

  const days = useMemo(() => logDays(log ?? []), [log])
  const chosen = days.includes(day) ? day : (days[0] ?? '')

  const report = useMemo(() => (project && chosen ? buildEcadReport(log ?? [], chosen, project) : null), [log, chosen, project])
  const lines: EcadLine[] = useMemo(
    () =>
      (report?.lines ?? []).map((l) => ({
        ...l,
        title: edits[l.entryId]?.title ?? l.title,
        authors: edits[l.entryId]?.authors ?? l.authors,
      })),
    [report, edits],
  )
  const current = useMemo(() => (report ? { ...report, lines } : null), [report, lines])

  if (!project) return null
  const header: EcadHeader = { evento, data: chosen, ...(project.ecad ?? DEFAULT_ECAD) }
  const warnings = current ? missing(current, header) : []
  const sheets = current ? forms(current) : []
  const checked = lines.filter((l) => l.checked)

  const changeHeader = (key: keyof EcadHeader, value: string): void => {
    if (key === 'evento') setEvento(value)
    else if (key !== 'data') useProjectStore.getState().updateEcad({ [key]: value })
  }

  const chooseDay = (value: string): void => {
    setDay(value)
    setEdits({})
  }

  // A marcação fica guardada na linha do registro: sobrevive a imprimir, trocar de dia e reabrir a janela.
  const check = (line: EcadLine, on: boolean): void => {
    if (!projectId) return
    setLog((entries) => entries?.map((e) => (e.id === line.entryId ? { ...e, excluded: !on } : e)) ?? null)
    setEntryExcluded(projectId, line.entryId, !on)
  }

  const edit = (line: EcadLine, field: 'title' | 'authors', value: string): void => {
    setEdits((e) => ({ ...e, [line.entryId]: { ...e[line.entryId], [field]: value } }))
    const songField: SongField = field === 'title' ? 'songTitle' : 'songAuthors'
    const update = songEditFor(project, line, songField, value)
    if (update) applyUpdates([update])
  }

  const readFiles = async (): Promise<void> => {
    if (!current) return
    setBusy('Lendo os arquivos…')
    try {
      const refs = songRefs(current.lines)
      const tags = new Map<string, SongTags | null>()
      for (const ref of refs) {
        const assetId = assetIdOf(project, ref)
        if (!assetId || tags.has(assetId)) continue
        const record = await getAsset(assetId)
        tags.set(assetId, record ? await readSongTags(record.blob) : null)
      }
      const updates = fillEmptySongs(useProjectStore.getState().project ?? project, refs, tags)
      applyUpdates(updates)
      toast(
        'info',
        updates.length === 0
          ? 'Nada a preencher: os arquivos não trazem título nem autores que faltam.'
          : `Preenchido pelos arquivos: ${updates.length} ${updates.length === 1 ? 'música' : 'músicas'}.`,
      )
    } catch {
      toast('error', 'Não foi possível ler os arquivos de áudio.')
    } finally {
      setBusy(null)
    }
  }

  const saveSheet = async (index: number): Promise<void> => {
    const form = sheets[index]
    if (!form) return
    // O seletor de arquivo precisa vir logo depois do clique.
    const target = await chooseSaveTarget(ecadFileName(evento, chosen, index + 1, sheets.length), XLSX_FILE)
    if (!target) return
    setBusy('Salvando a planilha…')
    try {
      await target.saveBytes(await ecadWorkbook(form, header))
      toast('info', `Planilha salva: ${target.description}`)
    } catch (err) {
      toast('error', `Não foi possível salvar a planilha: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const print = (): void => {
    if (playing) return
    // A janela fica aberta: depois de imprimir o operador ainda salva a planilha com as mesmas marcações.
    printPage(window, `ECAD - ${evento} - ${brDate(chosen).replaceAll('/', '-')}`, () => {})
  }

  return (
    <>
      <Modal
        size="xl"
        title="Relatório do ECAD"
        onClose={close}
        scrollBody
        footer={
          <>
            {playing ? (
              <p role="status" className="text-sm font-semibold text-warn">
                Tem som tocando. A janela de impressão pausa o app, então imprimir espera o silêncio.
              </p>
            ) : (
              <p className="text-sm text-faint">A planilha segue o formulário do ECAD, 31 músicas por folha.</p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {sheets.map((form, i) => (
                <TextButton
                  key={form.first}
                  tone="go"
                  icon={<FileSpreadsheet size={16} aria-hidden />}
                  disabled={busy !== null}
                  onClick={() => void saveSheet(i)}
                >
                  {sheets.length > 1 ? `Salvar parte ${i + 1} de ${sheets.length}` : 'Salvar planilha do ECAD'}
                </TextButton>
              ))}
              <TextButton icon={<Printer size={16} aria-hidden />} disabled={playing || checked.length === 0} onClick={print}>
                Imprimir
              </TextButton>
            </div>
          </>
        }
      >
        {log === null ? (
          <p role="status" className="flex items-center gap-2 text-sm text-dim">
            <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden />
            Lendo o registro…
          </p>
        ) : !current ? (
          <p className="text-dim">{EMPTY_MESSAGE}</p>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="max-w-xs">
              <Field label="Dia">
                <select value={chosen} onChange={(e) => chooseDay(e.target.value)} className={textInputClass}>
                  {days.map((d) => (
                    <option key={d} value={d}>
                      {brDate(d)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <EcadHeaderFields header={header} onChange={changeHeader} />
            <div className="flex flex-wrap items-center gap-2">
              <TextButton icon={<FileText size={16} aria-hidden />} disabled={busy !== null} onClick={() => void readFiles()}>
                Ler dos arquivos
              </TextButton>
              {busy !== null && (
                <span role="status" className="flex items-center gap-2 text-sm font-semibold text-warn">
                  <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden />
                  {busy}
                </span>
              )}
            </div>
            {warnings.length > 0 && (
              <div role="status" className="rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 text-sm text-warn">
                <p className="font-semibold">Falta para o formulário sair completo:</p>
                <ul className="mt-1 list-disc pl-5">
                  {warnings.map((w, i) => (
                    <li key={`${i}-${w}`}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
            <EcadLinesTable lines={lines} onCheck={check} onEdit={edit} />
          </div>
        )}
      </Modal>
      {/* A cópia que vai para o papel fica fora do app (#root), que some na impressão (index.css). */}
      {current &&
        createPortal(
          <div className="print-host">
            <EcadSheetView header={header} lines={checked} />
          </div>,
          document.body,
        )}
    </>
  )
}
