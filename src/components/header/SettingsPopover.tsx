import { SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import type { DuckMode } from '../../domain/types'
import { LIMITS } from '../../domain/validation'
import { selectOutput, setPresenterRemote } from '../../services/session'
import { usePlaybackStore } from '../../store/playbackStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { SwitchField } from '../common/fields'

/**
 * Ajustes de operação: saída de áudio e passador de slides (desta máquina) e comportamento do
 * ducking e dos fades (do evento).
 */
export function SettingsPopover() {
  const [open, setOpen] = useState(false)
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
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Ajustes de áudio"
        title="Ajustes de áudio"
        onClick={() => setOpen((v) => !v)}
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
      <h3 className="font-display text-base font-semibold">{title}</h3>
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
}

function SliderRow({ label, value, min, max, step, format, onChange }: SliderRowProps) {
  return (
    <label className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-sm">
      <span className="text-dim">{label}</span>
      <span className="text-right font-mono tabular-nums">{format(value)}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="col-span-2"
      />
    </label>
  )
}

const seconds = (value: number): string => `${value.toFixed(1)} s`
const percent = (value: number): string => `${Math.round(value * 100)}%`

function SettingsPanel() {
  const settings = useProjectStore((s) => s.project?.settings)
  const update = useProjectStore((s) => s.updateSettings)
  const output = usePlaybackStore((s) => s.engine.output)
  const presenterRemote = useUiStore((s) => s.presenterRemote)
  if (!settings) return null

  const duckModes: Array<[DuckMode, string]> = [
    ['toggle', 'Aperta liga, aperta desliga'],
    ['push', 'Segurar'],
  ]

  return (
    <div
      role="dialog"
      aria-label="Ajustes de áudio"
      className="absolute right-0 top-full z-30 mt-2 flex w-[340px] flex-col gap-3 rounded-xl border border-line-strong bg-panel p-4 shadow-2xl shadow-black/50"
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
                  {device.label}
                </option>
              ))}
            </select>
            {!output.labelsAvailable && (
              <button
                type="button"
                onClick={() => void AudioEngine.get().revealOutputNames()}
                className="self-start text-sm text-select hover:underline"
              >
                Mostrar o nome das saídas
              </button>
            )}
            {!output.labelsAvailable && (
              <p className="text-xs text-faint">
                O navegador pede permissão de microfone só para listar as saídas. Nada é gravado.
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-warn">Este navegador não deixa escolher a saída. Use o Chrome ou o Edge.</p>
        )}
      </Section>

      <div className="border-t border-line pt-3">
        <SwitchField
          label="Passador de slides"
          description="PageDown toca a próxima faixa; PageUp volta a seleção."
          checked={presenterRemote}
          onChange={(on) => void setPresenterRemote(on)}
        />
      </div>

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
          label="Emenda das faixas que repetem"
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
