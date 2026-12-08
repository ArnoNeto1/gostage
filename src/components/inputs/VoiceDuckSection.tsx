import { useRef } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { linToDb, meterPosition } from '../../audio/metering'
import type { InputMeterReading } from '../../audio/types'
import { DEFAULT_VOICE_DUCK } from '../../audio/voiceGate'
import { setVoiceDuck, turnOffVoiceDuck } from '../../app/voiceDuck'
import { dbText, holdText, VOICE_CALIBRATION_HINT } from '../../app/voiceText'
import { useFrame } from '../../hooks/useFrame'
import { useVoiceStore } from '../../store/voiceStore'
import { SliderField, SwitchField } from '../common/fields'

const METER_FLOOR_DB = -60

/**
 * Selo "voz" da lista de entradas: aparece com a chave ligada e acende quando há voz. Clicar desliga o
 * abaixar pela voz dessa entrada na hora (saída rápida quando a voz prende a música embaixo).
 */
export function VoiceBadge({ id, name }: { id: string; name: string }) {
  const enabled = useVoiceStore((s) => s.configs[id]?.enabled ?? false)
  const voiced = useVoiceStore((s) => s.voiced[id] ?? false)
  if (!enabled) return null
  return (
    <button
      type="button"
      aria-label={`Desligar o abaixar pela voz em ${name}`}
      title="Desligar o abaixar pela voz"
      onClick={(event) => {
        event.stopPropagation()
        turnOffVoiceDuck(id, name)
      }}
      className={`shrink-0 rounded px-1.5 text-[11px] font-semibold uppercase leading-4 transition-colors ${
        voiced ? 'border border-warn bg-warn text-base' : 'border border-line text-faint hover:border-warn hover:text-warn'
      }`}
    >
      voz
    </button>
  )
}

/** Nível (RMS, o que o detector usa) da entrada contra o limite; escreve direto no DOM, sem re-render. */
function VoiceMeter({ id, thresholdDb, active }: { id: string; thresholdDb: number; active: boolean }) {
  const fillRef = useRef<HTMLSpanElement>(null)
  const reading = useRef<InputMeterReading>({ rms: 0, peak: 0 })
  const voiced = useVoiceStore((s) => s.voiced[id] ?? false)

  useFrame(() => {
    const fill = fillRef.current
    if (!fill) return
    const open = active && AudioEngine.get().inputs.readMeter(id, reading.current)
    const db = open ? linToDb(reading.current.rms) : METER_FLOOR_DB
    fill.style.transform = `scaleX(${meterPosition(db, METER_FLOOR_DB)})`
    fill.style.backgroundColor = db > thresholdDb ? 'var(--color-warn)' : 'var(--color-go)'
  })

  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-base">
        <span ref={fillRef} className="absolute inset-0 origin-left" style={{ transform: 'scaleX(0)' }} />
        <span
          className="absolute inset-y-0 w-0.5 bg-ink"
          style={{ left: `${meterPosition(thresholdDb, METER_FLOOR_DB) * 100}%` }}
        />
      </span>
      <span
        role="status"
        aria-label={voiced ? 'Voz detectada' : 'Sem voz'}
        className={`w-9 rounded px-1.5 text-center text-xs font-semibold uppercase ${
          voiced ? 'bg-warn text-base' : 'border border-line text-faint'
        }`}
      >
        voz
      </span>
    </div>
  )
}

/** "Abaixar a música quando houver voz": chave, sensibilidade com o medidor ao vivo e tempo para subir. */
export function VoiceDuckSection({ id, active }: { id: string; active: boolean }) {
  const config = useVoiceStore((s) => s.configs[id]) ?? DEFAULT_VOICE_DUCK
  return (
    <section className="flex flex-col gap-3">
      <SwitchField
        label="Abaixar a música quando houver voz"
        description="Funciona com a entrada cortada: o app só escuta."
        checked={config.enabled}
        onChange={(enabled) => setVoiceDuck(id, { enabled })}
      />
      {config.enabled && (
        <>
          <SliderField
            label="Sensibilidade"
            value={config.thresholdDb}
            min={-60}
            max={-10}
            step={1}
            format={dbText}
            onChange={(thresholdDb) => setVoiceDuck(id, { thresholdDb })}
          />
          <VoiceMeter id={id} thresholdDb={config.thresholdDb} active={active} />
          <p className="text-xs text-dim">{VOICE_CALIBRATION_HINT}</p>
          <SliderField
            label="Subir depois de"
            value={config.holdSeconds}
            min={0.5}
            max={5}
            step={0.5}
            format={holdText}
            onChange={(holdSeconds) => setVoiceDuck(id, { holdSeconds })}
          />
        </>
      )}
    </section>
  )
}
