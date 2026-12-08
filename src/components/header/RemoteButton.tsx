import { Smartphone } from 'lucide-react'
import { isDesktopApp } from '../../app/desktopBridge'
import { remoteButtonLabel } from '../../app/remoteText'
import { useRemoteStore } from '../../store/remoteStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'

/** Abre a janela do controle pelo celular. Só existe no app de Windows. */
export function RemoteButton() {
  const status = useRemoteStore((s) => s.status)
  if (!isDesktopApp()) return null
  const connected = status.enabled && status.clients > 0
  return (
    <TextButton
      icon={
        <span className="relative flex">
          <Smartphone size={16} aria-hidden />
          {connected && <span aria-hidden className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-go ring-1 ring-panel" />}
        </span>
      }
      title="Controlar o GoStage pelo celular, na mesma rede"
      compactBelow="full"
      onClick={() => useUiStore.getState().openDialog('remote')}
    >
      {remoteButtonLabel(status)}
    </TextButton>
  )
}
