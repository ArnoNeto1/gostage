import { Printer } from 'lucide-react'
import { useMemo, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { buildPrintSheet } from '../../app/printSheet'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'
import { printPage } from './printPage'
import { PrintSheetView } from './PrintSheetView'

/** Botão do cabeçalho do roteiro. Vale também no ao vivo: imprimir não muda nada no evento. */
export function PrintButton() {
  const hasProject = useProjectStore((s) => s.project !== null)
  return (
    <TextButton
      icon={<Printer size={16} aria-hidden />}
      disabled={!hasProject}
      title="Imprimir roteiro: folha para o mestre de cerimônias e o diretor (Ctrl+P)"
      compactBelow="2xl"
      onClick={() => useUiStore.getState().openDialog('print')}
    >
      Imprimir roteiro
    </TextButton>
  )
}

/** Roteiro para imprimir: prévia da folha (como papel) e o botão Imprimir. */
export function PrintDialog() {
  const open = useUiStore((s) => s.dialog === 'print')
  return open ? <PrintDialogBody /> : null
}

function PrintDialogBody() {
  const close = useUiStore((s) => s.closeDialog)
  const project = useProjectStore((s) => s.project)
  const assets = useProjectStore((s) => s.assets)
  // A janela de impressão do navegador pausa a página inteira (emendas, atalhos, contadores):
  // com som tocando, imprimir espera o silêncio.
  const playing = usePlaybackStore((s) => s.engine.activeCount > 0)
  const [now, setNow] = useState(() => new Date())
  const keymap = useKeymapStore((s) => s.map)
  const sheet = useMemo(() => (project ? buildPrintSheet(project, assets, now, keymap) : null), [project, assets, now, keymap])
  if (!sheet) return null

  const print = (): void => {
    if (playing) return
    // A folha sai com a hora da impressão, não a da abertura da prévia.
    flushSync(() => setNow(new Date()))
    // Impressão feita, a janela fecha: aberta, o botão Imprimir ficaria focado e os atalhos parados,
    // e o Espaço (o operador esperando TOCAR) imprimiria de novo — e a impressão congela a página.
    printPage(window, `Roteiro - ${sheet.eventName}`, close)
  }

  return (
    <>
      <Modal
        size="xl"
        title="Imprimir roteiro"
        onClose={close}
        footer={
          <>
            {playing ? (
              <p role="status" className="text-sm font-semibold text-warn">
                Tem som tocando. A janela de impressão pausa o app, então imprimir espera o silêncio.
              </p>
            ) : (
              <p className="text-sm text-faint">
                Folha A4 em pé. Para guardar em PDF, escolha “Salvar como PDF” na janela de impressão.
              </p>
            )}
            <button
              type="button"
              disabled={playing}
              onClick={print}
              className="flex h-10 shrink-0 items-center gap-2 rounded-md bg-select px-6 font-display text-lg font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Printer size={18} aria-hidden />
              Imprimir
            </button>
          </>
        }
      >
        <div className="max-h-[65vh] overflow-auto rounded-lg bg-base p-4 ring-1 ring-line">
          <div className="mx-auto w-[210mm] bg-white p-[12mm] shadow-xl shadow-black/50">
            <PrintSheetView sheet={sheet} />
          </div>
        </div>
      </Modal>
      {/* A cópia que vai para o papel fica fora do app (#root), que some na impressão (index.css). */}
      {createPortal(
        <div className="print-host">
          <PrintSheetView sheet={sheet} />
        </div>,
        document.body,
      )}
    </>
  )
}
