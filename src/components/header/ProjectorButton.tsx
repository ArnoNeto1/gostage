import { Presentation } from 'lucide-react'
import { isDesktopApp } from '../../app/desktopBridge'
import { projectorButtonLabel } from '../../app/projectorText'
import { useProjectorStore } from '../../store/projectorStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'

/** Abre a janela do telão (projetor ou segundo monitor). Só existe no app de Windows. */
export function ProjectorButton() {
  const open = useProjectorStore((s) => s.open)
  const blank = useProjectorStore((s) => s.blank)
  if (!isDesktopApp()) return null
  return (
    <TextButton
      icon={<Presentation size={16} aria-hidden />}
      tone={open && blank ? 'warn' : 'neutral'}
      title="Telão: imagem e vídeo no projetor ou no segundo monitor"
      compactBelow="full"
      onClick={() => useUiStore.getState().openDialog('projector')}
    >
      {projectorButtonLabel(open, blank)}
    </TextButton>
  )
}
