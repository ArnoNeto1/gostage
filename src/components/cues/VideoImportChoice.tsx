import { AudioLines, MonitorPlay } from 'lucide-react'
import type { VideoMode } from '../../app/importActions'
import { TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'

/**
 * "Vídeo no roteiro": uma pergunta por importação que tem vídeo (só no app de Windows). Fechar a janela
 * não importa nada.
 */
export function VideoImportChoice({ count, onChoose, onCancel }: { count: number; onChoose: (mode: VideoMode) => void; onCancel: () => void }) {
  const which = count === 1 ? 'este vídeo' : `estes ${count} vídeos`
  return (
    <Modal
      title="Vídeo no roteiro"
      size="md"
      onClose={onCancel}
      footer={
        <>
          <TextButton icon={<AudioLines size={16} aria-hidden />} onClick={() => onChoose('sound')}>
            Só o som
          </TextButton>
          <TextButton tone="go" icon={<MonitorPlay size={16} aria-hidden />} onClick={() => onChoose('screen')}>
            Vídeo no telão
          </TextButton>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-sm">
        <p>Como {which} entra no roteiro?</p>
        <p className="text-dim">
          <strong className="text-ink">Vídeo no telão:</strong> a imagem aparece no telão e o som sai nas caixas. O vídeo é
          copiado para este computador (não vai na cópia de segurança).
        </p>
        <p className="text-dim">
          <strong className="text-ink">Só o som:</strong> entra só o áudio do vídeo, como uma música.
        </p>
      </div>
    </Modal>
  )
}
