import { MicVocal } from 'lucide-react'
import type { Cue } from '../../domain/types'
import { desktopSeparationHost, insideDesktopApp } from '../../services/separationHost'
import { SEPARATION_CREDIT, separationBlock } from '../../services/separationProtocol'
import { openSeparation, useStemSeparation } from '../../services/stemSeparation'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'

/**
 * "Separar voz…" no editor da faixa. Só no app de Windows com um WebView2 Runtime que entrega
 * buffers compartilhados (no navegador, ou com o Runtime antigo, fica desabilitado, com a dica), no
 * modo edição, com tudo em silêncio e com um áudio de até 15 min de duração conhecida. O motivo de
 * não poder aparece ao lado, em texto.
 */
export function SeparateVoiceButton({ cue }: { cue: Cue }) {
  const duration = useProjectStore((s) => (cue.assetId ? (s.assets[cue.assetId]?.duration ?? 0) : 0))
  const hasAudio = useProjectStore((s) => cue.assetId !== null && s.assets[cue.assetId] !== undefined)
  const mode = useUiStore((s) => s.mode)
  const playing = usePlaybackStore((s) => s.engine.activeCount > 0)
  const running = useStemSeparation((s) => s.phase !== 'idle')
  const desktop = insideDesktopApp()
  const sharedBuffers = desktopSeparationHost() !== null
  const block = separationBlock({ desktop, sharedBuffers, mode, playing, running, hasAudio, duration })

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-dim">Voz e instrumental</span>
      <div className="flex items-center gap-3">
        <TextButton
          icon={<MicVocal size={15} aria-hidden />}
          disabled={block !== null}
          title={block ?? 'Cria duas faixas novas: o instrumental e a voz desta música'}
          onClick={() => openSeparation(cue.id)}
        >
          Separar voz…
        </TextButton>
        <p className={`text-xs ${block && desktop ? 'text-warn' : 'text-faint'}`}>
          {block ?? 'Cria duas faixas novas: o instrumental e a voz.'}
        </p>
      </div>
      <p className="text-xs text-faint">{SEPARATION_CREDIT}</p>
    </div>
  )
}
