import { FileSpreadsheet } from 'lucide-react'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton, type CompactBelow } from '../common/buttons'

/** Abre o relatório do ECAD do evento aberto (só no modo edição). */
export function EcadButton({ compactBelow }: { compactBelow?: CompactBelow }) {
  const hasProject = useProjectStore((s) => s.project !== null)
  return (
    <TextButton
      icon={<FileSpreadsheet size={16} aria-hidden />}
      disabled={!hasProject}
      title="Relatório do ECAD: as músicas que tocaram, para o formulário do ECAD"
      compactBelow={compactBelow}
      onClick={() => useUiStore.getState().openDialog('ecad')}
    >
      Relatório do ECAD
    </TextButton>
  )
}
