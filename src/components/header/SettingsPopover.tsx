import { SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { previewOptionId, previewSharesEventOutput } from '../../audio/decisions'
import type { OutputState } from '../../audio/types'
import { presenterDescription } from '../../app/keymapText'
import { LOWER_MODE_OPTIONS, showLowerLevel } from '../../app/lowerText'
import type { DuckMode } from '../../domain/types'
import { LIMITS } from '../../domain/validation'
import { selectOutput, selectPreviewOutput, setPresenterRemote, setPreviewVolume } from '../../services/session'
import { useKeymapStore } from '../../store/keymapStore'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { EqFields } from '../common/EqFields'
import { SwitchField } from '../common/fields'

/**
 * Ajustes de operação: saída de áudio, fone da prévia e passador de slides (desta máquina) e
 * nivelamento das músicas, equalizador do Geral, ducking e fades (do evento). Aberto/fechado fica no
 * uiStore: a checagem antes do evento também abre os ajustes.
 */
export function SettingsPopover() {
  const open = useUiStore((s) => s.settingsOpen)
  const setOpen = useUiStore((s) => s.setSettingsOpen)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.shiftKey) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, setOpen])

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Ajustes de áudio"
        title="Ajustes de áudio"
        onClick={() => setOpen(!open)}
        className={`rounded-lg border p-2 transition-colors ${
          open ? 'border-select bg-select/15 text-ink' : 'border-line text-dim hover:border-line-strong hover:text-ink'
        }`}
      >
        <SlidersHorizontal size={20} aria-hidden />
      </button>
      {open && <SettingsPanel />}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <h3 className="font-display text-[1rem] font-semibold">{title}</h3>
      {children}
    </section>
  )
}

interface SliderRowProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
  disabled?: boolean
}

function SliderRow({ label, value, min, max, step, format, onChange, disabled }: SliderRowProps) {
  return (
    <label className={`grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-sm ${disabled ? 'opacity-50' : ''}`}>
      <span className="text-dim">{label}</span>
      <span className="text-right font-mono tabular-nums">{format(value)}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className="col-span-2 disabled:cursor-not-allowed"
      />
    </label>
  )
}

const seconds = (value: number): string => `${value.toFixed(1)} s`
const percent = (value: number): string => `${Math.round(value * 100)}%`

/**
 * Nome da opção "Padrão do sistema". Fixada num aparelho real (`activeDeviceId`), diz onde o som está:
 * o nome que o navegador dá ("Padrão - X") acompanha a troca do Windows e sugeriria que o som foi junto.
 */
function defaultOptionLabel(output: OutputState, label: string): string {
  if (output.deviceId !== '' || output.activeDeviceId === '') return label
  const pinned = output.devices.find((device) => device.deviceId === output.activeDeviceId)?.label
  return pinned ? `Padrão do sistema (tocando em ${pinned})` : 'Padrão do sistema'
}

function SettingsPanel() {
  const settings = useProjectStore((s) => s.project?.settings)
  const update = useProjectStore((s) => s.updateSettings)
  const output = usePlaybackStore((s) => s.engine.output)
  const presenterRemote = useUiStore((s) => s.presenterRemote)
  const presenterKeys = useKeymapStore((s) => presenterDescription(s.map))
  if (!settings) return null

  const duckModes: Array<[DuckMode, string]> = [
    ['toggle', 'Aperta liga, aperta desliga'],
    ['push', 'Segurar'],
  ]

  return (
    <div
      role="dialog"
      aria-label="Ajustes de áudio"
      className="absolute right-0 top-full z-30 mt-2 flex max-h-[calc(100vh-7rem)] w-[340px] flex-col gap-3 overflow-y-auto rounded-xl border border-line-strong bg-panel p-4 shadow-2xl shadow-black/50"
    >
      <Section title="Saída de áudio">
        {output.supported ? (
          <>
            <select
              value={output.deviceId}
              onChange={(event) => void selectOutput(event.target.value)}
              className="rounded-md border border-line bg-base px-2 py-1.5 text-sm text-ink"
            >
              {output.devices.length === 0 && <option value="">Padrão do sistema</option>}
              {output.devices.map((device) => (
                <option key={device.deviceId || 'padrao'} value={device.deviceId}>
                  {device.deviceId === '' ? defaultOptionLabel(output, device.label) : device.label}
                </option>
              ))}
            </select>
            {!output.labelsAvailable && <RevealNamesButton />}
            {!output.labelsAvailable && (
              <p className="text-xs text-faint">
                O navegador pede permissão de microfone para mostrar o nome das saídas; ela também serve para as entradas
                ao vivo. Nada é gravado.
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-warn">Este navegador não deixa escolher a saída. Use o Chrome ou o Edge.</p>
        )}
      </Section>

      <PreviewSection />

      <div className="border-t border-line pt-3">
        <SwitchField
          label="Passador de slides"
          description={presenterKeys}
          checked={presenterRemote}
          onChange={(on) => void setPresenterRemote(on)}
        />
      </div>

      <div className="border-t border-line pt-3">
        <SwitchField
          label="Nivelar o volume das músicas"
          description="Mede cada faixa do roteiro e deixa todas no mesmo volume, mesmo vindas de fontes diferentes. Os efeitos não mudam."
          checked={settings.levelMusic}
          onChange={(levelMusic) => update({ levelMusic })}
        />
      </div>

      {/* Acerto da sala: vale a qualquer hora, inclusive no ao vivo, sempre em rampa. */}
      <Section title="Equalizador do Geral (som da sala)">
        <p className="text-xs text-dim">
          Acerta o som da sala para tudo que sai nas caixas: faixas, efeitos e entradas ao vivo. A prévia no fone fica de
          fora.
        </p>
        <EqFields
          label="Equalizador do Geral"
          value={settings.masterEq}
          onChange={(masterEq) => update({ masterEq })}
          confirmReset
        />
      </Section>

      <Section title="Microfone (abaixar trilhas)">
        <div
          role="radiogroup"
          aria-label="Como o botão Microfone funciona"
          className="grid grid-cols-2 gap-1 rounded-lg bg-base p-1"
        >
          {duckModes.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={settings.duckMode === mode}
              onClick={() => update({ duckMode: mode })}
              className={`rounded-md px-2 py-1.5 text-sm leading-tight font-medium ${
                settings.duckMode === mode ? 'bg-panel-2 text-ink' : 'text-dim hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <SliderRow
          label="Nível das trilhas com o microfone aberto"
          value={settings.duckLevel}
          min={0}
          max={0.6}
          step={0.01}
          format={percent}
          onChange={(duckLevel) => update({ duckLevel })}
        />
      </Section>

      <Section title="O botão Abaixar">
        <div role="radiogroup" aria-label="Como o botão Abaixar funciona" className="flex flex-col gap-1 rounded-lg bg-base p-1">
          {LOWER_MODE_OPTIONS.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={settings.lowerMode === mode}
              onClick={() => update({ lowerMode: mode })}
              className={`rounded-md px-2 py-1.5 text-left text-sm leading-tight font-medium ${
                settings.lowerMode === mode ? 'bg-panel-2 text-ink' : 'text-dim hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {showLowerLevel(settings.lowerMode) && (
          <SliderRow
            label="Volume do fundo"
            value={settings.lowerLevel}
            min={LIMITS.lowerLevel[0]}
            max={LIMITS.lowerLevel[1]}
            step={0.01}
            format={percent}
            onChange={(lowerLevel) => update({ lowerLevel })}
          />
        )}
      </Section>

      <Section title="Tempos">
        <SliderRow
          label="Abaixar tudo"
          value={settings.fadeAllDuration}
          min={LIMITS.fadeAll[0]}
          max={10}
          step={0.5}
          format={seconds}
          onChange={(fadeAllDuration) => update({ fadeAllDuration })}
        />
        <SliderRow
          label="Botão Abaixar de cada faixa"
          value={settings.manualFadeOut}
          min={LIMITS.manualFadeOut[0]}
          max={8}
          step={0.5}
          format={seconds}
          onChange={(manualFadeOut) => update({ manualFadeOut })}
        />
        <SliderRow
          label="Emenda das faixas e efeitos que repetem"
          value={settings.loopCrossfade}
          min={0}
          max={3}
          step={0.1}
          format={seconds}
          onChange={(loopCrossfade) => update({ loopCrossfade })}
        />
      </Section>
    </div>
  )
}

/** Pede permissão de microfone só para o navegador revelar os nomes das saídas (nada é gravado). */
function RevealNamesButton() {
  return (
    <button
      type="button"
      onClick={() => void AudioEngine.get().outputs.revealNames()}
      className="self-start text-sm text-select hover:underline"
    >
      Mostrar o nome das saídas
    </button>
  )
}

/**
 * Fone da prévia do editor (preferência desta máquina): com um fone escolhido, "Ouvir o começo" e
 * "Ouvir o final" tocam só nele, fora do volume Geral, do MICROFONE e do limitador do evento.
 */
function PreviewSection() {
  const output = usePlaybackStore((s) => s.engine.output)
  const preview = usePlaybackStore((s) => s.engine.preview)
  const phonesChosen = preview.deviceId !== ''
  const listed = output.devices.some((device) => previewOptionId(device.deviceId) === preview.deviceId)

  if (!output.supported) {
    return (
      <Section title="Prévia (fone)">
        <p className="text-sm text-warn">Este navegador não deixa escolher a saída da prévia. Use o Chrome ou o Edge.</p>
        {phonesChosen && (
          <button
            type="button"
            onClick={() => void selectPreviewOutput('')}
            className="self-start text-sm text-select hover:underline"
          >
            Usar as mesmas caixas do evento
          </button>
        )}
      </Section>
    )
  }

  return (
    <Section title="Prévia (fone)">
      <select
        aria-label="Saída da prévia"
        value={preview.deviceId}
        onChange={(event) => void selectPreviewOutput(event.target.value)}
        className="rounded-md border border-line bg-base px-2 py-1.5 text-sm text-ink"
      >
        <option value="">Mesmas caixas do evento</option>
        {output.devices.map((device) => (
          <option key={device.deviceId || 'padrao'} value={previewOptionId(device.deviceId)}>
            {device.label}
          </option>
        ))}
        {phonesChosen && !listed && <option value={preview.deviceId}>Fone escolhido (fora da lista)</option>}
      </select>
      {!output.labelsAvailable && <RevealNamesButton />}
      {preview.route === 'unavailable' ? (
        <p className="text-xs font-semibold text-warn">
          Fone da prévia desconectado: a prévia não toca até ele voltar (nem nas caixas do evento).
        </p>
      ) : phonesChosen && previewSharesEventOutput(preview.deviceId, output.activeDeviceId || output.deviceId, output.devices) ? (
        <p className="text-xs text-warn">É a mesma saída do evento: o público também ouve a prévia.</p>
      ) : null}
      <SliderRow
        label="Volume da prévia"
        value={preview.volume}
        min={0}
        max={1}
        step={0.01}
        format={percent}
        disabled={!phonesChosen}
        onChange={(volume) => void setPreviewVolume(volume)}
      />
    </Section>
  )
}
