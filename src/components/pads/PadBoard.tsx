import { Layers, Library, Pencil, Plus, Power, RotateCcw } from 'lucide-react'
import { memo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { triggerPad } from '../../app/controller'
import { hasFiles } from '../../app/dropGuard'
import { assignPadFromFile } from '../../app/importActions'
import { padKeyLabel } from '../../app/keymap'
import { PADS_PER_BANK, PAD_BANKS, PAD_COLORS, PAD_MODE_LABEL as MODE_LABEL } from '../../domain/defaults'
import type { Pad, PadBank, PadMode } from '../../domain/types'
import { AUDIO_ACCEPT_ATTR, isVideoFile } from '../../domain/validation'
import { useFrame } from '../../hooks/useFrame'
import { VIDEO_PROGRESS } from '../../services/videoAudio'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'

const EMPTY_PADS: Pad[] = []
const SLOTS = Array.from({ length: PADS_PER_BANK }, (_, slot) => slot)

const MODE_ICON: Record<PadMode, ReactNode> = {
  overlap: <Layers size={15} aria-hidden />,
  retrigger: <RotateCcw size={15} aria-hidden />,
  toggle: <Power size={15} aria-hidden />,
}

/**
 * Mesa de pads: efeitos e vinhetas de disparo instantâneo, em dois bancos de 12 (teclas 1–9, 0, Q, W no padrão;
 * cada slot mostra a tecla atual do operador).
 */
export function PadBoard() {
  const bank = useUiStore((s) => s.padBank)
  const live = useUiStore((s) => s.mode === 'live')
  const pads = useProjectStore((s) => s.project?.pads ?? EMPTY_PADS)

  return (
    <section aria-label="Mesa de efeitos" className="flex min-h-0 flex-1 flex-col rounded-xl border border-line bg-panel">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
        <h2 className="font-display text-2xl font-semibold">Mesa de efeitos</h2>
        <BankTabs pads={pads} />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-[repeat(4,minmax(4.5rem,1fr))] gap-2 p-3">
        {SLOTS.map((slot) => {
          const pad = pads.find((p) => p.bank === bank && p.slot === slot)
          return pad ? (
            <PadButton key={pad.id} pad={pad} live={live} />
          ) : (
            <EmptyPad key={`${bank}-${slot}`} bank={bank} slot={slot} live={live} />
          )
        })}
      </div>
    </section>
  )
}

/** Abas dos bancos. Um ponto âmbar avisa que há pad tocando no banco escondido. */
function BankTabs({ pads }: { pads: Pad[] }) {
  const bank = useUiStore((s) => s.padBank)
  const setBank = useUiStore((s) => s.setPadBank)
  const voices = usePlaybackStore((s) => s.engine.padVoices)
  return (
    <div role="tablist" aria-label="Bancos de efeitos" className="ml-auto flex gap-1 rounded-lg bg-base p-1">
      {PAD_BANKS.map((id: PadBank) => {
        const inBank = pads.filter((p) => p.bank === id)
        const playing = inBank.some((p) => (voices[p.id] ?? 0) > 0)
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={bank === id}
            onClick={() => setBank(id)}
            className={`relative rounded-md px-3 py-1 font-display text-[1rem] font-semibold transition-colors ${
              bank === id ? 'bg-panel-2 text-ink' : 'text-dim hover:text-ink'
            }`}
          >
            Banco {id}
            <span className="ml-1.5 font-mono text-xs text-faint">{inBank.length}</span>
            {playing && bank !== id && (
              <span aria-label="tocando" className="absolute top-1 right-1 h-2 w-2 rounded-full bg-warn" />
            )}
          </button>
        )
      })}
    </div>
  )
}

const PadButton = memo(function PadButton({ pad, live }: { pad: Pad; live: boolean }) {
  const engine = AudioEngine.get()
  const voices = usePlaybackStore((s) => s.engine.padVoices[pad.id] ?? 0)
  // Reavaliado a cada snapshot do motor (a decodificação termina → snapshot novo).
  const ready = usePlaybackStore(() => (pad.assetId ? engine.isPadReady(pad.assetId) : false))
  const fillRef = useRef<HTMLDivElement>(null)
  const color = PAD_COLORS[pad.color]
  const hotkey = useKeymapStore((s) => padKeyLabel(s.map, pad.slot))

  // Progresso preenchendo o próprio pad, escrito direto no DOM a cada frame.
  useFrame(() => {
    const fill = fillRef.current
    if (!fill) return
    const progress = engine.readPadProgress(pad.id)
    fill.style.transform = `scaleX(${progress < 0 ? 0 : progress})`
  })

  const status = !pad.assetId ? 'Sem áudio' : !ready ? 'Carregando' : voices > 1 ? `${voices} vozes` : voices === 1 ? 'Tocando' : MODE_LABEL[pad.mode]

  const onDrop = (event: DragEvent): void => {
    if (!hasFiles(event)) return
    event.preventDefault()
    useUiStore.getState().pushToast('warning', `O efeito "${pad.name}" já tem áudio. Para trocar, use o lápis do efeito.`)
  }

  // O pad mede a própria altura (container query): em pad baixo (notebook, "Tocando agora" cheio)
  // some a linha de estado e o nome fica em uma linha, mas o nome nunca some.
  return (
    <div
      className="relative min-h-0 [container-type:size]"
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={onDrop}
    >
      <button
        type="button"
        disabled={!pad.assetId}
        aria-label={`${pad.name}, ${hotkey ? `tecla ${hotkey}` : 'sem tecla'}`}
        aria-pressed={pad.mode === 'toggle' ? voices > 0 : undefined}
        onPointerDown={(event) => {
          // Dispara no aperto (não no soltar): latência mínima. Só botão principal.
          if (event.button === 0) triggerPad(pad)
        }}
        onKeyDown={(event) => {
          // Enter segurado não repete o disparo (nem o Enter que veio segurado de outro botão).
          if (event.key === 'Enter' && !event.repeat) triggerPad(pad)
        }}
        className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-lg border-2 p-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 [@container(max-height:88px)]:py-1.5"
        style={{ borderColor: voices > 0 ? color : `${color}80`, backgroundColor: `${color}1f` }}
      >
        <span
          ref={fillRef}
          aria-hidden
          className="pointer-events-none absolute inset-0 origin-left"
          style={{ backgroundColor: `${color}66`, transform: 'scaleX(0)' }}
        />
        <span className="relative flex items-start justify-between gap-2">
          {hotkey ? <kbd className="rounded bg-base/70 px-1.5 py-0.5 font-mono text-sm font-bold text-ink">{hotkey}</kbd> : <span />}
          <span className="flex items-center gap-1 text-dim" title={`Modo ${MODE_LABEL[pad.mode]}${pad.loop ? ', repetindo' : ''}`}>
            {pad.loop && <span className="font-mono text-[10px] font-bold">REPETIR</span>}
            {MODE_ICON[pad.mode]}
          </span>
        </span>
        <span className="relative line-clamp-2 shrink-0 font-display text-xl leading-tight font-semibold [@container(max-height:113px)]:line-clamp-1">
          {pad.name}
        </span>
        <span
          className={`relative text-xs font-medium [@container(max-height:88px)]:hidden ${voices > 0 ? 'text-ink' : 'text-dim'}`}
        >
          {status}
        </span>
      </button>
      {!live && (
        <button
          type="button"
          data-pad-edit={`${pad.bank}${pad.slot}`}
          aria-label={`Editar o efeito ${pad.name}`}
          title="Editar efeito"
          onClick={() => useUiStore.getState().openPadEditor(pad.id)}
          className="absolute right-1.5 bottom-1.5 rounded-md bg-base/70 p-1.5 text-dim hover:text-ink"
        >
          <Pencil size={14} aria-hidden />
        </button>
      )}
    </div>
  )
})

/**
 * Slot vazio. No modo edição: clique para escolher um áudio, solte um arquivo do PC em cima ou abra
 * a biblioteca de efeitos (o botão do canto).
 */
function EmptyPad({ bank, slot, live }: { bank: PadBank; slot: number; live: boolean }) {
  const [over, setOver] = useState(false)
  /** O que o slot diz enquanto importa; `null` = livre. */
  const [busy, setBusy] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const hotkey = useKeymapStore((s) => padKeyLabel(s.map, slot))
  /** Como o slot é chamado no nome dos botões: pela tecla ou, sem tecla, pela posição na grade. */
  const target = hotkey ? `a tecla ${hotkey}` : `o ${slot + 1}º efeito`

  if (live) {
    return (
      <div className="flex items-start rounded-lg border-2 border-dashed border-line/60 p-2.5">
        <kbd className="font-mono text-sm font-bold text-faint">{hotkey}</kbd>
      </div>
    )
  }

  const assign = async (file: File): Promise<void> => {
    // De um vídeo só o som entra, e extrair demora: o slot diz o que está acontecendo.
    setBusy(isVideoFile(file) ? VIDEO_PROGRESS : 'Importando')
    await assignPadFromFile(bank, slot, file)
    setBusy(null)
  }

  // O slot mede a própria largura (container query): estreito, o botão da biblioteca fica só no ícone.
  return (
    <div
      className="relative min-h-0 [container-type:size]"
      onDragOver={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        setOver(false)
        const file = event.dataTransfer.files[0]
        if (file) void assign(file)
      }}
    >
      <button
        type="button"
        disabled={busy !== null}
        aria-label={busy ?? `Escolher arquivo para ${target}`}
        title="Escolher um áudio do computador (ou solte o arquivo aqui)"
        onClick={() => inputRef.current?.click()}
        className={`flex h-full w-full flex-col items-start justify-between rounded-lg border-2 border-dashed p-2.5 text-left transition-colors ${
          over ? 'border-go bg-go/10' : 'border-line hover:border-line-strong'
        }`}
      >
        <kbd className="font-mono text-sm font-bold text-faint">{hotkey}</kbd>
        <span className="flex items-center gap-1.5 text-sm text-dim">
          <Plus size={15} aria-hidden />
          {busy ?? (over ? 'Solte aqui' : 'Áudio')}
        </span>
      </button>
      {busy === null && !over && (
        <button
          type="button"
          aria-label={`Biblioteca de efeitos para ${target}`}
          title="Biblioteca de efeitos: sons prontos, que tocam sem internet"
          onClick={() => useUiStore.getState().openLibrary({ kind: 'pad', bank, slot })}
          className="absolute right-1.5 bottom-1.5 flex items-center gap-1 rounded-md border border-line bg-panel px-1.5 py-1 text-xs font-semibold text-dim hover:border-line-strong hover:text-ink"
        >
          <Library size={14} aria-hidden />
          <span className="hidden [@container(min-width:168px)]:inline">Biblioteca</span>
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={AUDIO_ACCEPT_ATTR}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void assign(file)
        }}
      />
    </div>
  )
}
