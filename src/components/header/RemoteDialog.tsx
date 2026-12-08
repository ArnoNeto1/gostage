import qrcode from 'qrcode-generator'
import { useMemo } from 'react'
import { remoteError, remoteHint } from '../../app/remoteText'
import { rotateRemoteCode, setRemoteEnabled } from '../../app/remoteBridge'
import { useRemoteStore } from '../../store/remoteStore'
import { useUiStore } from '../../store/uiStore'
import { ConfirmButton } from '../common/buttons'
import { Modal } from '../common/Modal'

/** Janela do controle pelo celular: chave, QR com o endereço, celulares conectados e troca do código. */
export function RemoteDialog() {
  const open = useUiStore((s) => s.dialog === 'remote')
  return open ? <RemoteDialogBody /> : null
}

function RemoteDialogBody() {
  const close = useUiStore((s) => s.closeDialog)
  const status = useRemoteStore((s) => s.status)
  const hint = remoteHint(status)
  const error = remoteError(status)
  const others = status.addresses.filter((a) => !status.url?.startsWith(`http://${a}:`))
  return (
    <Modal title="Celular" onClose={close}>
      <div className="flex flex-col gap-4">
        <label className="flex items-center gap-3 font-display text-base font-semibold">
          <input
            type="checkbox"
            role="switch"
            checked={status.enabled}
            onChange={(event) => setRemoteEnabled(event.target.checked)}
            className="h-5 w-5"
          />
          Controlar pelo celular
        </label>
        {error && (
          <p role="alert" className="rounded-md border border-stop/50 bg-stop/10 px-3 py-2 text-sm text-stop">
            {error}
          </p>
        )}
        {status.enabled && status.url && (
          <div className="flex flex-col items-center gap-2">
            <QrCode text={status.url} />
            <p className="break-all text-center font-mono text-sm select-all">{status.url}</p>
          </div>
        )}
        {status.enabled && status.addresses.length > 1 && (
          <div className="text-sm">
            <p className="font-semibold text-dim">Outros endereços deste computador</p>
            <ul className="font-mono">
              {others.map((address) => (
                <li key={address}>{`http://${address}:${status.port ?? ''}/`}</li>
              ))}
            </ul>
          </div>
        )}
        {status.enabled && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-semibold">Celulares conectados: {status.clients}</span>
            <ConfirmButton label="Trocar código" confirmLabel="Trocar mesmo?" onConfirm={rotateRemoteCode} />
            <span className="text-xs text-dim">Os celulares conectados vão precisar ler o QR de novo.</span>
          </div>
        )}
        {hint && <p className="text-sm text-dim">{hint}</p>}
      </div>
    </Modal>
  )
}

/** QR desenhado em <svg> (sem imagem), escuro sobre branco com a margem de 4 módulos que a leitura pede. */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    let d = ''
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`
    return { size: count + 8, path: d }
  }, [text])
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR do endereço do celular" shapeRendering="crispEdges" className="h-64 w-64 rounded-md bg-white">
      <path d={path} fill="#000" />
    </svg>
  )
}
