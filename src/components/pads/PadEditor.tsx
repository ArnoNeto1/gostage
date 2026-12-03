import { Layers, Power, RotateCcw, Trash } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { assignPadFromFile, clearPad } from '../../app/importActions'
import { PAD_COLORS, PAD_COLOR_IDS, padHotkey } from '../../domain/defaults'
import type { Pad, PadColor, PadMode } from '../../domain/types'
import { LIMITS } from '../../domain/validation'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { ConfirmButton } from '../common/buttons'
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

const COLOR_LABEL: Record<PadColor, string> = {
  slate: 'Grafite',
  blue: 'Azul',
  green: 'Verde',
  amber: 'Âmbar',
  red: 'Vermelho',
  violet: 'Violeta',
  cyan: 'Ciano',
  pink: 'Rosa',
}

const MODES: ReadonlyArray<ChoiceOption<PadMode>> = [
  {
    value: 'overlap',
    title: 'Sobrepor',
    description: 'Cada toque toca por cima, sem cortar o anterior.',
    icon: <Layers size={18} aria-hidden />,
  },
  {
    value: 'retrigger',
    title: 'Recomeçar',
    description: 'Cada toque recomeça o som do zero.',
    icon: <RotateCcw size={18} aria-hidden />,
  },
  {
    value: 'toggle',
    title: 'Liga-desliga',
    description: 'Um toque liga, o próximo desliga com saída gradual.',
    icon: <Power size={18} aria-hidden />,
  },
]

/** Edição de um pad (só no modo edição). Mudanças valem na hora e são salvas sozinhas. */
export function PadEditor() {
  const editingId = useUiStore((s) => s.editingPadId)
  const pad = useProjectStore((s) => (editingId ? s.project?.pads.find((p) => p.id === editingId) : undefined))
  const close = useCallback(() => useUiStore.getState().closePadEditor(), [])

  // Pad esvaziado ou evento trocado com o editor aberto: fecha.
  useEffect(() => {
    if (editingId && !pad) close()
  }, [editingId, pad, close])

  if (!pad) return null

  const update = (patch: Partial<Pad>): void => {
    useProjectStore.getState().updatePad(pad.id, patch)
    // Volume vale já para o que está tocando.
    if (patch.volume !== undefined) AudioEngine.get().setPadVolume(pad.id, patch.volume)
  }

  return (
    <Modal
      size="md"
      title={`Efeito ${pad.bank}${padHotkey(pad.slot)}`}
      onClose={close}
      footer={
        <>
          <ConfirmButton
            icon={<Trash size={15} aria-hidden />}
            label="Esvaziar efeito"
            confirmLabel="Confirmar"
            onConfirm={() => {
              close()
              clearPad(pad.id)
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
        <Field label="Nome">
          <input value={pad.name} maxLength={60} onChange={(e) => update({ name: e.target.value })} className={textInputClass} />
        </Field>

        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-dim">Cor</legend>
          <div role="radiogroup" aria-label="Cor do efeito" className="flex flex-wrap gap-2">
            {PAD_COLOR_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={pad.color === id}
                aria-label={COLOR_LABEL[id]}
                title={COLOR_LABEL[id]}
                onClick={() => update({ color: id })}
                className={`h-8 w-8 rounded-md ring-offset-2 ring-offset-panel ${pad.color === id ? 'ring-2 ring-ink' : ''}`}
                style={{ backgroundColor: PAD_COLORS[id] }}
              />
            ))}
          </div>
        </fieldset>

        <AudioFileField assetId={pad.assetId} warnLong onFile={(file) => assignPadFromFile(pad.bank, pad.slot, file)} />

        <ChoiceCards legend="Ao tocar no efeito" value={pad.mode} options={MODES} onChange={(mode) => update({ mode })} />

        <SwitchField
          label="Repetir"
          description="Repete até desligar. Repetindo, o efeito passa a ser Liga-desliga (um toque liga, outro desliga)."
          checked={pad.loop}
          onChange={(loop) => update(loop && pad.mode === 'overlap' ? { loop, mode: 'toggle' } : { loop })}
        />

        <SliderField
          label="Volume"
          value={pad.volume}
          min={LIMITS.padVolume[0]}
          max={LIMITS.padVolume[1]}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(volume) => update({ volume })}
        />
        <div className="grid grid-cols-2 gap-4">
          <SliderField
            label="Entrada gradual"
            value={pad.fadeIn}
            min={LIMITS.padFade[0]}
            max={LIMITS.padFade[1]}
            step={0.1}
            format={formatSeconds}
            onChange={(fadeIn) => update({ fadeIn })}
          />
          <SliderField
            label="Saída gradual (ao desligar)"
            value={pad.fadeOut}
            min={LIMITS.padFade[0]}
            max={LIMITS.padFade[1]}
            step={0.1}
            format={formatSeconds}
            onChange={(fadeOut) => update({ fadeOut })}
          />
        </div>
      </div>
    </Modal>
  )
}
