import { Library } from 'lucide-react'
import { useUiStore, type LibraryTarget } from '../../store/uiStore'
import { TextButton, type CompactBelow } from '../common/buttons'

/** "Biblioteca": abre a biblioteca de efeitos para pôr um som pronto no destino (efeito ou roteiro). */
export function LibraryButton({ target, compactBelow }: { target: LibraryTarget; compactBelow?: CompactBelow }) {
  return (
    <TextButton
      icon={<Library size={15} aria-hidden />}
      title={
        target.kind === 'pad'
          ? 'Biblioteca de efeitos: sons prontos, que tocam sem internet'
          : 'Biblioteca de efeitos: põe um som pronto no fim do roteiro (contagem, tom de teste…)'
      }
      compactBelow={compactBelow}
      onClick={() => useUiStore.getState().openLibrary(target)}
    >
      Biblioteca
    </TextButton>
  )
}
