import { RotateCcw } from 'lucide-react'
import { useId } from 'react'
import { EQ_BAND_IDS, EQ_BAND_LABEL, FLAT_EQ } from '../../domain/defaults'
import type { EqBand, EqBands } from '../../domain/types'
import { EQ_STEP, LIMITS, isFlatEq } from '../../domain/validation'
import { ConfirmButton, TextButton } from './buttons'

// Equalizador de 3 faixas: o mesmo controle no editor da faixa e nos Ajustes (equalizador do Geral).

/** Ganho como o operador lê: "+3 dB", "0 dB", "−4,5 dB" (sinal de menos de verdade e vírgula). */
export function formatEqDb(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0 dB'
  const text = Math.abs(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 })
  return `${value > 0 ? '+' : '−'}${text} dB`
}

/** "Graves +3 dB, Médios 0 dB, Agudos −2 dB". */
export function describeEq(eq: EqBands): string {
  return EQ_BAND_IDS.map((band) => `${EQ_BAND_LABEL[band]} ${formatEqDb(eq[band])}`).join(', ')
}

interface EqFieldsProps {
  value: EqBands
  onChange: (next: EqBands) => void
  /**
   * Com legenda (editor da faixa): um quadro com a legenda e o Zerar ao lado dela, e as três faixas
   * lado a lado. Sem legenda (Ajustes): as faixas uma embaixo da outra e o Zerar embaixo delas.
   */
  legend?: string
  /** Sem legenda: nome do grupo para leitores de tela. */
  label?: string
  /** Sem legenda: Zerar em dois toques (no Geral muda o som da sala inteira, e no ao vivo não há Desfazer). */
  confirmReset?: boolean
}

/**
 * Graves, Médios e Agudos (−12 a +12 dB, passos de 0,5 dB), cada um com o valor à vista, e o Zerar.
 * Sliders nativos: Tab chega em cada um, as setas mudam 0,5 dB, Home e End vão aos extremos e o
 * leitor de tela fala o valor em dB. A marca no meio do trilho é o 0 dB.
 */
export function EqFields({ value, onChange, legend, label, confirmReset = false }: EqFieldsProps) {
  const id = useId()
  const zeroMark = `${id}zero`
  const flat = isFlatEq(value)
  const reset = (): void => onChange({ ...FLAT_EQ })
  const icon = <RotateCcw size={14} aria-hidden />
  const sliders = (
    <>
      <datalist id={zeroMark}>
        <option value={0} />
      </datalist>
      <div className={legend ? 'grid grid-cols-3 gap-x-4' : 'flex flex-col gap-2'}>
        {EQ_BAND_IDS.map((band) => (
          <EqSlider
            key={band}
            band={band}
            value={value[band]}
            list={zeroMark}
            onChange={(gain) => onChange({ ...value, [band]: gain })}
          />
        ))}
      </div>
    </>
  )

  if (legend) {
    // O Zerar fica na linha da legenda: o quadro não ganha uma linha só para ele. O nome do grupo é
    // só a legenda (sem o texto do botão).
    return (
      <fieldset aria-labelledby={`${id}titulo`} className="rounded-lg border border-line p-3">
        <legend className="flex items-center gap-3 px-1 text-sm font-semibold text-dim">
          <span id={`${id}titulo`}>{legend}</span>
          <button
            type="button"
            aria-label="Zerar o equalizador"
            title="Volta as três faixas para 0 dB"
            disabled={flat}
            onClick={reset}
            className="flex items-center gap-1 text-xs font-medium text-select hover:underline disabled:cursor-not-allowed disabled:text-faint disabled:no-underline"
          >
            {icon}
            Zerar
          </button>
        </legend>
        {sliders}
      </fieldset>
    )
  }

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      {sliders}
      <div className="flex justify-end">
        {confirmReset ? (
          // `key`: zerado, o botão volta desarmado (senão ficaria em "Zerar mesmo?" até o tempo acabar).
          <ConfirmButton
            key={flat ? 'zerado' : 'ajustado'}
            label="Zerar"
            confirmLabel="Zerar mesmo?"
            icon={icon}
            disabled={flat}
            onConfirm={reset}
          />
        ) : (
          <TextButton icon={icon} disabled={flat} title="Volta as três faixas para 0 dB" onClick={reset}>
            Zerar
          </TextButton>
        )}
      </div>
    </div>
  )
}

interface EqSliderProps {
  band: EqBand
  value: number
  /** Id do datalist com a marca do 0 dB. */
  list: string
  onChange: (gain: number) => void
}

function EqSlider({ band, value, list, onChange }: EqSliderProps) {
  const text = formatEqDb(value)
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="flex items-baseline justify-between gap-2">
        <span className="font-semibold text-dim">{EQ_BAND_LABEL[band]}</span>
        <span className={`font-mono tabular-nums ${value === 0 ? 'text-dim' : 'text-ink'}`}>{text}</span>
      </span>
      <input
        type="range"
        min={LIMITS.eqGain[0]}
        max={LIMITS.eqGain[1]}
        step={EQ_STEP}
        value={value}
        list={list}
        aria-valuetext={text}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  )
}
