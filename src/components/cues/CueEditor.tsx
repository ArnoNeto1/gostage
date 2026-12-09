import { ArrowRightLeft, Layers, Trash, TrendingDown } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { isDesktopApp } from '../../app/desktopBridge'
import { levelingGainDb, playRegion } from '../../audio/decisions'
import { TAGS, TAG_IDS } from '../../domain/defaults'
import type { AssetLoudness, AssetRhythm, Cue, TagId, TransitionMode } from '../../domain/types'
import { isVideoCue } from '../../domain/screen'
import { sequenceFor, sequenceLockText } from '../../domain/sequence'
import { LIMITS, SONG_TEXT_MAX } from '../../domain/validation'
import { importAudioFile } from '../../services/assetService'
import { readSongTags, songFieldsOnReplace } from '../../services/songTags'
import { useLoudnessQueue } from '../../services/loudnessQueue'
import { prioritizeRhythm, useRhythmQueue, vampBeatsPending, vampRhythmRequest } from '../../services/rhythmQueue'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { ConfirmButton } from '../common/buttons'
import { EqFields } from '../common/EqFields'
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
import { ScreenField } from './ScreenField'
import { SmartFollowField } from './SmartFollowField'
import { VideoTrim } from './VideoTrim'
import { SeparateVoiceButton } from '../separation/SeparateVoiceButton'
import { TrimSection } from '../waveform/TrimSection'
import { useCueWaveform } from '../waveform/useWaveformStatus'
import { enableVampSection } from '../waveform/vampSection'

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

/** Edição rápida de uma cue. As mudanças valem na hora e são salvas sozinhas. */
export function CueEditor() {
  const editingId = useUiStore((s) => s.editingCueId)
  const cue = useProjectStore((s) => (editingId ? s.project?.cues.find((c) => c.id === editingId) : undefined))
  const locked = useProjectStore((s) => (s.project && cue ? sequenceLockText(sequenceFor(cue, s.project.lists)) : null))
  const sequence = useProjectStore((s) => (s.project && cue ? sequenceFor(cue, s.project.lists).sequenceFollow : false))
  const close = useCallback(() => {
    AudioEngine.get().stopPreview()
    useUiStore.getState().closeEditor()
  }, [])

  // Cue apagada ou evento trocado com o editor aberto: fecha.
  useEffect(() => {
    if (editingId && !cue) close()
  }, [editingId, cue, close])

  if (!cue || cue.step) return null // passo: quem abre é o StepEditor
  const update: Update = (patch) => useProjectStore.getState().updateCue(cue.id, patch)
  // Linha de vídeo: sem forma de onda, Loop, Repetir trecho, Troca inteligente, Separar voz nem troca do áudio.
  const video = isVideoCue(cue)

  return (
    <Modal
      title="Editar faixa"
      size="xl"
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
      {/* Três faixas: quem é a faixa e o arquivo; o trecho (forma de onda na largura toda); como ela toca. */}
      <div className="flex flex-col gap-5">
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          <div className="flex flex-col gap-4">
            <Field label="Nome">
              <input value={cue.name} onChange={(e) => update({ name: e.target.value })} className={textInputClass} />
            </Field>
            <Field label="Título da música">
              <input
                value={cue.songTitle}
                maxLength={SONG_TEXT_MAX}
                onChange={(e) => update({ songTitle: e.target.value })}
                className={textInputClass}
              />
            </Field>
            <Field label="Autores" hint="Para o relatório do ECAD. Vários autores separados por barra.">
              <input
                value={cue.songAuthors}
                maxLength={SONG_TEXT_MAX}
                onChange={(e) => update({ songAuthors: e.target.value })}
                className={textInputClass}
              />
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
          </div>
          <div className="flex flex-col gap-4">
            <TagPicker value={cue.tag} onChange={(tag) => update({ tag })} />
            {!video && (
              <AudioFileField
                assetId={cue.assetId}
                onFile={async (file) => {
                  try {
                    // Etiquetas do arquivo original; áudio novo, música nova (sem etiquetas, os campos esvaziam).
                    const tags = readSongTags(file)
                    const meta = await importAudioFile(file)
                    update({ assetId: meta.id, ...songFieldsOnReplace(await tags) })
                  } catch (err) {
                    useUiStore.getState().pushToast('error', err instanceof Error ? err.message : String(err))
                  }
                }}
              />
            )}
            {!video && <SeparateVoiceButton cue={cue} />}
            {/* Imagem presa à música: só no app de Windows (o telão só existe nele). */}
            {!video && isDesktopApp() && <ScreenField cue={cue} update={update} />}
          </div>
        </div>
        {video ? <VideoTrim cue={cue} update={update} /> : <CueTrim cue={cue} update={update} />}
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          <div className="flex flex-col gap-4">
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
            {!video && (
              <SwitchField
                label="Repetir sem parar"
                description="Repete sem parar, com emenda suave. Bom para fundo de chamada de alunos."
                checked={cue.loop}
                onChange={(loop) => update({ loop })}
              />
            )}
            {/* Exclusivo com o de cima (normalizeCue): ligar um desliga o outro. */}
            {!video && (
              <SwitchField
                label="Repetir um trecho até o TOCAR"
                description="Repete o trecho marcado na forma de onda até o TOCAR; depois a música segue até o fim. Bom para a entrada da noiva."
                checked={cue.vamp}
                onChange={(on) => update(on ? vampOnPatch(cue) : { vamp: false })}
              />
            )}
            {/* Vale na hora, também no que já está tocando desta faixa e na prévia (pela ponte do motor). */}
            <EqFields legend="Equalizador" value={cue.eq} onChange={(eq) => update({ eq })} />
          </div>
          <div className="flex flex-col gap-4">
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
                  : (locked ?? 'Perto do fim, a próxima faixa do roteiro entra sozinha, em transição cruzada (só se ela ainda for a próxima).')
              }
              checked={(sequence || cue.autoFollow) && !cue.loop}
              disabled={cue.loop || locked !== null}
              onChange={(autoFollow) => update({ autoFollow })}
            />
            {!sequence && cue.autoFollow && !cue.loop && (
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
            {(sequence || cue.autoFollow) && !cue.loop && !video && (
              <SmartFollowField cue={cue} update={update} />
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}

/** Tempos fortes analisados do áudio (s, no arquivo), ou `null` sem análise. */
const downbeatsOf = (rhythm: AssetRhythm | null | undefined): Float32Array | null =>
  rhythm?.status === 'analyzed' ? rhythm.downbeats : null

/**
 * Ligar o Repetir trecho, numa gravação só (um passo de Desfazer): com o trecho guardado, se ele ainda cabe na região
 * (desligar e ligar de novo não o perde); senão o padrão (com as batidas, 4 compassos a partir do primeiro tempo forte;
 * sem, até 8 s depois do Trim In, a partir de onde a música começa). Sem trecho que caiba, o pedido é recusado.
 */
function vampOnPatch(cue: Cue): Partial<Cue> {
  const asset = cue.assetId ? useProjectStore.getState().assets[cue.assetId] : undefined
  const region = playRegion(asset?.duration ?? 0, cue.trimIn, cue.trimOut)
  return { vamp: true, ...enableVampSection(cue, region, downbeatsOf(asset?.rhythm), asset?.waveform ?? null) }
}

/** "Trecho que toca" da faixa: forma de onda da fila de medição; cursor na prévia ou na própria faixa. */
function CueTrim({ cue, update }: { cue: Cue; update: Update }) {
  const duration = useProjectStore((s) => (cue.assetId ? (s.assets[cue.assetId]?.duration ?? 0) : 0))
  const rhythm = useProjectStore((s) => (cue.assetId ? s.assets[cue.assetId]?.rhythm : undefined))
  // Trecho ligado e o ritmo do áudio ainda falta: ele passa na frente da fila de análise (o encaixe e o padrão).
  const rhythmRequest = useProjectStore((s) =>
    s.project ? vampRhythmRequest(cue, cue.assetId ? s.assets[cue.assetId] : undefined, s.project.lists) : null,
  )
  useEffect(() => (rhythmRequest ? prioritizeRhythm([rhythmRequest]) : undefined), [rhythmRequest])
  const analyzing = useRhythmQueue((s) => vampBeatsPending(rhythmRequest, s))
  const waveform = useCueWaveform(cue.assetId)
  const vamp = cue.vamp
    ? { vampStart: cue.vampStart, vampEnd: cue.vampEnd, downbeats: downbeatsOf(rhythm), onChange: update, analyzing }
    : undefined
  return (
    <TrimSection
      target={cue}
      duration={duration}
      waveform={waveform}
      previewSource={cue}
      readPosition={() => AudioEngine.get().readCuePosition(cue.id)}
      onChange={update}
      vamp={vamp}
    />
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
      return 'Volume não medido (arquivo longo demais ou sem duração conhecida)'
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
