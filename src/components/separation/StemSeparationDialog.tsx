import { LoaderCircle, MicVocal, TriangleExclamationPoint } from 'lucide-react'
import { useEffect, useState } from 'react'
import { SEPARATION_CREDIT, formatRemaining, remainingSeconds } from '../../services/separationProtocol'
import {
  cancelSeparation,
  closeSeparation,
  startSeparation,
  useStemSeparation,
  type SeparationState,
} from '../../services/stemSeparation'
import { emendsNext } from '../../services/stemCues'
import { quoted } from '../../store/editLabels'
import { useProjectStore } from '../../store/projectStore'
import { Modal } from '../common/Modal'

const primaryButton = 'h-10 rounded-md bg-select px-6 font-display text-lg font-semibold text-white hover:brightness-110'
const secondaryButton = 'h-10 rounded-md border border-line px-5 font-semibold text-ink hover:border-line-strong'

/**
 * Separação de voz: a confirmação e os erros são janelas; enquanto separa, um painel no canto que
 * não bloqueia nada — o operador pode tocar ou entrar no ao vivo a qualquer momento (e isso
 * cancela a separação na hora: o show vem antes).
 */
export function StemSeparationDialog() {
  const state = useStemSeparation()
  switch (state.phase) {
    case 'idle':
      return null
    case 'confirm':
    case 'error':
      return <Decision state={state} />
    default:
      return <ProgressPanel state={state} />
  }
}

function Decision({ state }: { state: SeparationState }) {
  const emends = useProjectStore((s) => {
    const cue = s.project?.cues.find((item) => item.id === state.cueId)
    return cue && s.project ? emendsNext(cue, s.project.settings) : false
  })
  return (
    <Modal
      title="Separar voz e instrumental"
      size="md"
      onClose={closeSeparation}
      footer={
        <>
          <p className="text-xs text-faint">{SEPARATION_CREDIT}</p>
          <div className="flex shrink-0 gap-2">
            {state.phase === 'confirm' ? (
              <>
                <button type="button" onClick={closeSeparation} className={secondaryButton}>
                  Voltar
                </button>
                <button type="button" onClick={() => void startSeparation()} className={primaryButton}>
                  Separar
                </button>
              </>
            ) : (
              <button type="button" onClick={closeSeparation} className={secondaryButton}>
                Fechar
              </button>
            )}
          </div>
        </>
      }
    >
      {state.phase === 'confirm' ? (
        <Confirm name={state.cueName} emends={emends} />
      ) : (
        <p role="alert" className="flex items-start gap-2 text-[1rem] text-ink">
          <TriangleExclamationPoint size={18} className="mt-0.5 shrink-0 text-stop" aria-hidden />
          {state.error}
        </p>
      )}
    </Modal>
  )
}

function Confirm({ name, emends }: { name: string; emends: boolean }) {
  const base = name.trim() || 'Faixa'
  return (
    <div className="flex flex-col gap-3 text-[1rem]">
      <p className="flex items-start gap-2">
        <MicVocal size={18} className="mt-1 shrink-0 text-dim" aria-hidden />
        <span>
          A IA separa a voz do instrumental de {quoted(name)} e cria duas faixas novas logo depois dela:{' '}
          <strong>{base} (instrumental)</strong> e <strong>{base} (voz)</strong>, com os mesmos ajustes
          {emends ? ', menos “Emendar na próxima”' : ''}. A faixa original não muda, e Desfazer tira as duas de uma vez.
        </span>
      </p>
      {emends && (
        <p className="flex items-start gap-2 text-sm">
          <TriangleExclamationPoint size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden />
          <span>
            {quoted(name)} emenda na próxima: depois da separação, a próxima passa a ser{' '}
            <strong>{base} (instrumental)</strong>. Confira a ordem do roteiro.
          </span>
        </p>
      )}
      <p className="text-sm text-dim">
        Leva alguns minutos (uma música de 4 min leva de 1 a 5 min, conforme o computador) e usa bastante o
        processador. Só roda no modo edição, com tudo em silêncio: tocar algo ou entrar no ao vivo cancela na hora.
      </p>
    </div>
  )
}

const PHASE_TEXT: Partial<Record<SeparationState['phase'], string>> = {
  decoding: 'Lendo o áudio da faixa…',
  loading: 'Preparando a IA…',
  saving: 'Gravando as duas faixas novas…',
}

function ProgressPanel({ state }: { state: SeparationState }) {
  const now = useNow(1000)
  const separating = state.phase === 'separating' && state.total > 0
  const percent = state.phase === 'saving' ? 100 : separating ? Math.floor((state.done / state.total) * 100) : 0
  const elapsed = state.startedAt === null ? 0 : now - state.startedAt
  const status = separating
    ? `Separando: ${percent}%. ${formatRemaining(remainingSeconds(elapsed, state.done, state.total))}.`
    : (PHASE_TEXT[state.phase] ?? '')

  return (
    <section
      aria-label="Separação de voz em andamento"
      data-top-layer
      className="fixed bottom-4 left-4 z-40 flex w-[420px] max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-xl border border-line-strong bg-panel p-4 shadow-2xl shadow-black/50"
    >
      <h2 className="flex items-center gap-2 font-display text-xl font-semibold">
        <MicVocal size={18} className="shrink-0 text-dim" aria-hidden />
        Separando voz e instrumental
      </h2>
      <p className="text-sm">
        {quoted(state.cueName)}. Tocar algo ou entrar no ao vivo cancela a separação.
      </p>
      <div
        role="progressbar"
        aria-label="Progresso da separação"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="relative h-2.5 overflow-hidden rounded-full bg-base"
      >
        <div className="absolute inset-y-0 left-0 rounded-full bg-select transition-[width] duration-500" style={{ width: `${percent}%` }} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="flex items-center gap-2 font-mono text-sm tabular-nums text-dim">
          <LoaderCircle size={15} className="shrink-0 motion-safe:animate-spin" aria-hidden />
          {status}
        </p>
        <button type="button" onClick={() => cancelSeparation()} className={`${secondaryButton} shrink-0`}>
          Cancelar
        </button>
      </div>
      <p className="text-xs text-faint">{SEPARATION_CREDIT}</p>
    </section>
  )
}

/** Relógio que atualiza a cada `intervalMs` (tempo estimado). */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}
