import { Library } from 'lucide-react'
import { useUiStore, type LibraryTarget } from '../../store/uiStore'
import { TextButton, type CompactBelow } from '../common/buttons'

interface LibraryButtonProps {
  target: LibraryTarget
  compactBelow?: CompactBelow
  /** Fica esperando (ex.: o editor do efeito importando um arquivo para o mesmo efeito). */
  disabled?: boolean
}

/** "Biblioteca": abre a biblioteca de efeitos para pôr um som pronto no destino (efeito ou roteiro). */
export function LibraryButton({ target, compactBelow, disabled }: LibraryButtonProps) {
  return (
    <TextButton
      icon={<Library size={15} aria-hidden />}
      title={
        target.kind === 'pad'
          ? 'Biblioteca de efeitos: sons prontos, que tocam sem internet'
          : 'Biblioteca de efeitos: põe um som pronto no fim do roteiro (aplausos, contagem…)'
      }
      compactBelow={compactBelow}
      disabled={disabled}
      onClick={() => useUiStore.getState().openLibrary(target)}
    >
      Biblioteca
    </TextButton>
  )
}
