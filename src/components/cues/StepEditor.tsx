import { Trash } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { cuesOf } from '../../domain/lists'
import { groupMembers, groupShortfallText, lineNumber, volumeTargetOptions } from '../../domain/steps'
import type { Cue, CueStep, GroupStep, VolumeStep, WaitStep } from '../../domain/types'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { ConfirmButton } from '../common/buttons'
import { ChoiceCards, Field, SliderField, SwitchField, formatSeconds, textInputClass, type ChoiceOption } from '../common/fields'
import { Modal } from '../common/Modal'
import { PhotoFields, SlideshowFields } from './ScreenStepFields'

const EMPTY: readonly Cue[] = []

const FROM_OPTIONS: ReadonlyArray<ChoiceOption<WaitStep['from']>> = [
  { value: 'end', title: 'O fim da linha de cima', description: 'Conta o tempo depois que a música de cima acabar.' },
  { value: 'start', title: 'O começo da linha de cima', description: 'Conta o tempo desde que a música de cima começar.' },
]

const percent = (v: number): string => `${Math.round(v * 100)}%`

type SetStep = (patch: Partial<CueStep>) => void

/** Editor de um passo (Volume, Esperar, Tocar juntas), no mesmo molde do editor da faixa. */
export function StepEditor() {
  const editingId = useUiStore((s) => s.editingCueId)
  const cue = useProjectStore((s) => (editingId ? s.project?.cues.find((c) => c.id === editingId) : undefined))
  const close = useCallback(() => useUiStore.getState().closeEditor(), [])
  const step = cue?.step

  // Passo apagado ou evento trocado com o editor aberto: fecha.
  useEffect(() => {
    if (editingId && !cue) close()
  }, [editingId, cue, close])

  if (!cue || !step) return null
  const setStep: SetStep = (patch) =>
    useProjectStore.getState().updateCue(cue.id, { step: { ...step, ...patch } as CueStep })

  return (
    <Modal
      title={`Editar passo: ${cue.name}`}
      size="md"
      onClose={close}
      footer={
        <>
          <ConfirmButton
            icon={<Trash size={15} aria-hidden />}
            label="Excluir passo"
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
      <div className="flex flex-col gap-4">
        {step.kind === 'volume' && <VolumeFields cue={cue} step={step} setStep={setStep} />}
        {step.kind === 'wait' && <WaitFields step={step} setStep={setStep} />}
        {step.kind === 'group' && <GroupFields cue={cue} step={step} setStep={setStep} />}
        {step.kind === 'photo' && <PhotoFields cueId={cue.id} step={step} />}
        {step.kind === 'slideshow' && <SlideshowFields cueId={cue.id} step={step} />}
        <Field label="Nota de deixa" hint="Aparece em destaque na linha durante o evento.">
          <textarea
            value={cue.note}
            rows={2}
            onChange={(e) => useProjectStore.getState().updateCue(cue.id, { note: e.target.value })}
            className={`${textInputClass} resize-y`}
          />
        </Field>
      </div>
    </Modal>
  )
}

function VolumeFields({ cue, step, setStep }: { cue: Cue; step: VolumeStep; setStep: SetStep }) {
  const all = useProjectStore((s) => s.project?.cues ?? EMPTY)
  // As músicas da lista do próprio passo.
  const cues = useMemo(() => cuesOf({ cues: all as Cue[] }, cue.listId), [all, cue.listId])
  const options = useMemo(() => volumeTargetOptions(cues), [cues])
  // Alvo apagado: o passo guarda o id e não age; o select diz a verdade, com uma opção desabilitada.
  const value = step.target ?? ''
  const deleted = step.target !== null && !options.some((o) => o.id === step.target)
  return (
    <>
      <Field label="Alvo">
        <select
          value={value}
          onChange={(e) => setStep({ target: e.target.value === '' ? null : e.target.value })}
          className={textInputClass}
        >
          {options.map((o) => (
            <option key={o.id ?? 'all'} value={o.id ?? ''}>
              {o.label}
            </option>
          ))}
          {deleted && (
            <option value={value} disabled>
              Música apagada
            </option>
          )}
        </select>
      </Field>
      <SliderField label="Volume" value={step.level} min={0} max={1} step={0.05} format={percent} onChange={(level) => setStep({ level })} />
      <SliderField label="Tempo" value={step.seconds} min={0} max={30} step={0.5} format={formatSeconds} onChange={(seconds) => setStep({ seconds })} />
      {step.level === 0 && (
        <SwitchField
          label="Parar ao chegar em 0%"
          description="Desligado, a música continua tocando sem som."
          checked={step.stopAtZero}
          onChange={(stopAtZero) => setStep({ stopAtZero })}
        />
      )}
    </>
  )
}

function WaitFields({ step, setStep }: { step: WaitStep; setStep: SetStep }) {
  return (
    <>
      <SecondsInput value={step.seconds} onChange={(seconds) => setStep({ seconds })} />
      <ChoiceCards legend="Contar a partir de" value={step.from} options={FROM_OPTIONS} onChange={(from) => setStep({ from })} />
    </>
  )
}

/** Campo numérico de 0,5 a 600 s: guarda o que se digita, grava só valor válido e, ao sair, mostra o gravado. */
function SecondsInput({ value, onChange }: { value: number; onChange: (seconds: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  // Valor mudou por fora (Desfazer/Refazer) e não é o que se digita: o campo volta a mostrar o gravado.
  useEffect(() => {
    setDraft((d) => (d !== null && Number(d.replace(',', '.')) !== value ? null : d))
  }, [value])
  return (
    <Field label="Segundos">
      <input
        type="number"
        min={0.5}
        max={600}
        step={0.5}
        value={draft ?? String(value)}
        onChange={(e) => {
          setDraft(e.target.value)
          const n = Number(e.target.value.replace(',', '.'))
          if (e.target.value !== '' && Number.isFinite(n) && n >= 0.5 && n <= 600) onChange(n)
        }}
        onBlur={() => setDraft(null)}
        className={textInputClass}
      />
    </Field>
  )
}

function GroupFields({ cue, step, setStep }: { cue: Cue; step: GroupStep; setStep: SetStep }) {
  const all = useProjectStore((s) => s.project?.cues ?? EMPTY)
  const cues = useMemo(() => cuesOf({ cues: all as Cue[] }, cue.listId), [all, cue.listId])
  const members = groupMembers(cues, cues.findIndex((c) => c.id === cue.id))
  return (
    <>
      <SliderField label="Quantas linhas de baixo" value={step.count} min={2} max={10} step={1} format={String} onChange={(count) => setStep({ count })} />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-dim">Linhas incluídas</span>
        {members.length === 0 ? (
          <p className="text-sm text-faint">Nenhuma linha abaixo.</p>
        ) : (
          <ul className="flex flex-col gap-1 rounded-md border border-line bg-base px-3 py-2 text-sm">
            {members.map((i) => (
              <li key={cues[i].id} className="truncate">
                <span className="font-mono tabular-nums text-faint">{lineNumber(i)}</span> {cues[i].name}
              </li>
            ))}
          </ul>
        )}
        {members.length < step.count && <p className="text-xs text-warn">{groupShortfallText(members.length)}</p>}
      </div>
    </>
  )
}
