import { ArrowRightLeft, Headphones, Layers, Square, Trash, TrendingDown, TriangleExclamationPoint } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { PREVIEW_PREFIX, levelingGainDb, playRegion, previewOptionId } from '../../audio/decisions'
import { TAGS, TAG_IDS } from '../../domain/defaults'
import type { AssetLoudness, Cue, TagId, TransitionMode } from '../../domain/types'
import { LIMITS } from '../../domain/validation'
import { formatDuration } from '../../lib/time'
import { importAudioFile } from '../../services/assetService'
import { useLoudnessQueue } from '../../services/loudnessQueue'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { ConfirmButton, TextButton } from '../common/buttons'
import {
  AudioFileField,
  ChoiceCards,
  Field,
  SliderField,
  SwitchField,
  formatSeconds,
  textInputClass,
  type ChoiceOption,
} from '../common/fields'
import { Modal } from '../common/Modal'
import { TimeInput } from '../common/TimeInput'

type Update = (patch: Partial<Cue>) => void

const TRANSITIONS: ReadonlyArray<ChoiceOption<TransitionMode>> = [
  {
    value: 'overlap',
    title: 'Sobrepor (livre)',
    description: 'Toca junto, sem mexer no que já está tocando.',
    icon: <Layers size={18} aria-hidden />,
  },
  {
    value: 'fadeOutOthers',
    title: 'Abaixar as anteriores',
    description: 'As outras faixas do roteiro saem, cada uma com a própria saída gradual.',
    icon: <TrendingDown size={18} aria-hidden />,
  },
  {
    value: 'crossfade',
    title: 'Transição cruzada',
    description: 'Esta entra enquanto as outras saem, no mesmo tempo.',
    icon: <ArrowRightLeft size={18} aria-hidden />,
  },
]

/** Edição rápida de uma cue (só no modo edição). As mudanças valem na hora e são salvas sozinhas. */
export function CueEditor() {
  const editingId = useUiStore((s) => s.editingCueId)
  const cue = useProjectStore((s) => (editingId ? s.project?.cues.find((c) => c.id === editingId) : undefined))
  const close = useCallback(() => {
    AudioEngine.get().stopPreview()
    useUiStore.getState().closeEditor()
  }, [])

  // Cue apagada ou evento trocado com o editor aberto: fecha.
  useEffect(() => {
    if (editingId && !cue) close()
  }, [editingId, cue, close])

  if (!cue) return null
  const update: Update = (patch) => useProjectStore.getState().updateCue(cue.id, patch)

  return (
    <Modal
      title="Editar faixa"
      onClose={close}
      footer={
        <>
          <ConfirmButton
            icon={<Trash size={15} aria-hidden />}
            label="Excluir faixa"
            confirmLabel="Confirmar exclusão"
            onConfirm={() => {
              close()
              useProjectStore.getState().removeCue(cue.id)
            }}
          />
          <button
            type="button"
            onClick={close}
            className="h-10 rounded-md bg-select px-6 font-display text-lg font-semibold text-white hover:brightness-110"
          >
            Pronto
          </button>
        </>
      }
    >
      <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
        <div className="flex flex-col gap-4">
          <Field label="Nome">
            <input value={cue.name} onChange={(e) => update({ name: e.target.value })} className={textInputClass} />
          </Field>
          <Field label="Nota de deixa" hint="Aparece em destaque na linha da faixa durante o evento.">
            <textarea
              value={cue.note}
              rows={3}
              onChange={(e) => update({ note: e.target.value })}
              placeholder="Ex.: soltar quando o diretor chamar o 9º ano B e deixar repetindo"
              className={`${textInputClass} resize-y`}
            />
          </Field>
          <TagPicker value={cue.tag} onChange={(tag) => update({ tag })} />
          <AudioFileField
            assetId={cue.assetId}
            onFile={async (file) => {
              try {
                update({ assetId: (await importAudioFile(file)).id })
              } catch (err) {
                useUiStore.getState().pushToast('error', err instanceof Error ? err.message : String(err))
              }
            }}
          />
        </div>
        <div className="flex flex-col gap-4">
          <TrimSection cue={cue} update={update} />
          <SliderField
            label="Volume"
            hint="Acima de 100% compensa arquivos gravados baixos."
            value={cue.volume}
            min={LIMITS.cueVolume[0]}
            max={LIMITS.cueVolume[1]}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(volume) => update({ volume })}
          />
          <LevelingNote assetId={cue.assetId} />
          <div className="grid grid-cols-2 gap-4">
            <SliderField
              label="Entrada gradual"
              value={cue.fadeIn}
              min={LIMITS.fadeIn[0]}
              max={LIMITS.fadeIn[1]}
              step={0.1}
              format={formatSeconds}
              onChange={(fadeIn) => update({ fadeIn })}
            />
            <SliderField
              label="Saída gradual"
              value={cue.fadeOut}
              min={LIMITS.fadeOut[0]}
              max={LIMITS.fadeOut[1]}
              step={0.1}
              format={formatSeconds}
              onChange={(fadeOut) => update({ fadeOut })}
            />
          </div>
          <SwitchField
            label="Repetir sem parar"
            description="Repete sem parar, com emenda suave. Bom para fundo de chamada de alunos."
            checked={cue.loop}
            onChange={(loop) => update({ loop })}
          />
          <ChoiceCards
            legend="Ao tocar esta faixa"
            value={cue.transition}
            options={TRANSITIONS}
            onChange={(transition) => update({ transition })}
          />
          {cue.transition === 'crossfade' && (
            <SliderField
              label="Duração da transição cruzada"
              value={cue.crossfadeDuration}
              min={LIMITS.crossfade[0]}
              max={LIMITS.crossfade[1]}
              step={0.5}
              format={formatSeconds}
              onChange={(crossfadeDuration) => update({ crossfadeDuration })}
            />
          )}
          <SwitchField
            label="Emendar na próxima"
            description={
              cue.loop
                ? 'Faixa que repete não termina: desligue o Repetir para emendar.'
                : 'Perto do fim, a próxima faixa do roteiro entra sozinha, em transição cruzada (só se ela ainda for a próxima).'
            }
            checked={cue.autoFollow && !cue.loop}
            disabled={cue.loop}
            onChange={(autoFollow) => update({ autoFollow })}
          />
          {cue.autoFollow && !cue.loop && (
            <SliderField
              label="Duração da transição ao emendar"
              hint="A próxima entra quando falta este tempo para acabar."
              value={cue.autoFollowSeconds}
              min={LIMITS.autoFollow[0]}
              max={LIMITS.autoFollow[1]}
              step={1}
              format={formatSeconds}
              onChange={(autoFollowSeconds) => update({ autoFollowSeconds })}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}

/** dB com uma casa, vírgula e sinal de verdade: "−6,2", "+3,0", "0,0". */
function formatDb(value: number, showPlus: boolean): string {
  const rounded = Math.round(value * 10) / 10
  const text = Math.abs(rounded).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (rounded < 0) return `−${text}`
  return showPlus && rounded > 0 ? `+${text}` : text
}

function levelingText(enabled: boolean, loudness: AssetLoudness | null, failed: boolean): string {
  if (!enabled) return 'Nivelamento desligado'
  if (loudness === null) return failed ? 'Volume não medido (não foi possível ler o áudio)' : 'Medindo o volume…'
  switch (loudness.status) {
    case 'tooLong':
      return 'Volume não medido (arquivo longo demais)'
    case 'silent':
      return 'Volume não medido (silencioso ou curto demais)'
    case 'measured':
      return `Volume medido: ${formatDb(loudness.lufs, false)} LUFS. Ajuste automático: ${formatDb(levelingGainDb(loudness), true)} dB.`
  }
}

/** "Nivelar o volume das músicas": o volume medido deste áudio e o ajuste que a faixa recebe ao tocar. */
function LevelingNote({ assetId }: { assetId: string | null }) {
  const enabled = useProjectStore((s) => s.project?.settings.levelMusic ?? true)
  const loudness = useProjectStore((s) => (assetId ? s.assets[assetId]?.loudness : undefined))
  const failed = useLoudnessQueue((s) => (assetId ? s.failed[assetId] === true : false))
  if (!assetId || loudness === undefined) return null
  return (
    <p role="status" className="-mt-2 text-xs text-faint">
      {levelingText(enabled, loudness, failed)}
    </p>
  )
}

function TagPicker({ value, onChange }: { value: TagId; onChange: (tag: TagId) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-semibold text-dim">Etiqueta</legend>
      <div role="radiogroup" aria-label="Etiqueta" className="flex flex-wrap gap-1.5">
        {TAG_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            onClick={() => onChange(id)}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm transition-colors ${
              value === id ? 'border-ink bg-panel-2 text-ink' : 'border-line text-dim hover:text-ink'
            }`}
          >
            <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: TAGS[id].color }} />
            {TAGS[id].label}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

function TrimSection({ cue, update }: { cue: Cue; update: Update }) {
  const engine = AudioEngine.get()
  const previewId = `${PREVIEW_PREFIX}${cue.id}`
  const duration = useProjectStore((s) => (cue.assetId ? (s.assets[cue.assetId]?.duration ?? 0) : 0))
  const ready = usePlaybackStore((s) => s.engine.ready)
  const audible = usePlaybackStore((s) => s.engine.channels.some((ch) => ch.cueId === cue.id || ch.cueId === previewId))
  const previewing = usePlaybackStore((s) => s.engine.channels.some((ch) => ch.cueId === previewId))
  const region = playRegion(duration, cue.trimIn, cue.trimOut)
  const canPreview = ready && cue.assetId !== null

  const markHere = (field: 'in' | 'out'): void => {
    const position = engine.readCuePosition(cue.id)
    if (position === null) return
    const rounded = Math.round(position * 10) / 10
    update(field === 'in' ? { trimIn: rounded } : { trimOut: rounded })
  }

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-dim">Trecho que toca</legend>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-14 text-sm text-dim">Começo</span>
        <TimeInput ariaLabel="Começo do trecho" value={cue.trimIn} onCommit={(v) => update({ trimIn: v ?? 0 })} />
        <TextButton disabled={!audible} title="Usa o ponto que está tocando agora" onClick={() => markHere('in')}>
          Marcar aqui
        </TextButton>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-14 text-sm text-dim">Fim</span>
        <TimeInput ariaLabel="Fim do trecho" value={cue.trimOut} placeholder="até o fim" onCommit={(v) => update({ trimOut: v })} />
        <TextButton disabled={!audible} title="Usa o ponto que está tocando agora" onClick={() => markHere('out')}>
          Marcar aqui
        </TextButton>
      </div>
      <p className="text-xs text-faint">
        Toca {Number.isFinite(region.length) ? formatDuration(region.length) : '--:--'} de {formatDuration(duration)}. Digite
        em minutos e segundos, como 1:23,5.
      </p>
      <div className="flex flex-wrap gap-2 pt-1">
        <TextButton disabled={!canPreview} icon={<Headphones size={15} aria-hidden />} onClick={() => void engine.previewCue(cue, 'start')}>
          Ouvir o começo
        </TextButton>
        <TextButton disabled={!canPreview} icon={<Headphones size={15} aria-hidden />} onClick={() => void engine.previewCue(cue, 'end')}>
          Ouvir o final
        </TextButton>
        {previewing && (
          <TextButton tone="stop" icon={<Square size={13} fill="currentColor" aria-hidden />} onClick={() => engine.stopPreview()}>
            Parar prévia
          </TextButton>
        )}
      </div>
      <PreviewNote />
    </fieldset>
  )
}

/** Onde a prévia sai: caixas do evento, fone do operador ou lugar nenhum (fone desconectado). */
function PreviewNote() {
  const preview = usePlaybackStore((s) => s.engine.preview)
  const output = usePlaybackStore((s) => s.engine.output)
  if (preview.route === 'main') return <p className="text-xs text-warn/90">A prévia sai nas mesmas caixas do evento.</p>
  if (preview.route === 'unavailable') {
    return (
      <p role="status" className="flex items-start gap-1.5 text-xs font-semibold text-warn">
        <TriangleExclamationPoint size={14} className="mt-px shrink-0" aria-hidden />
        {output.supported
          ? 'Fone da prévia desconectado: a prévia não toca até ele voltar (ou troque em Ajustes de áudio).'
          : 'Este navegador não toca a prévia no fone: troque em Ajustes de áudio.'}
      </p>
    )
  }
  const label = output.devices.find((d) => previewOptionId(d.deviceId) === preview.deviceId)?.label
  return (
    <p className="flex items-center gap-1.5 text-xs text-dim">
      <Headphones size={14} className="shrink-0" aria-hidden />
      {label ? `A prévia sai no fone: ${label}` : 'A prévia sai no fone escolhido em Ajustes de áudio.'}
    </p>
  )
}
