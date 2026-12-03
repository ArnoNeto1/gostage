import { Pencil } from 'lucide-react'
import { useRef } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { linToDb, meterPosition } from '../../audio/metering'
import type { InputChannelState, InputMeterReading } from '../../audio/types'
import { setInputCut, setInputVolume, swapInputDevice } from '../../app/inputActions'
import { useFrame } from '../../hooks/useFrame'
import { useUiStore } from '../../store/uiStore'
import { IconButton, TextButton } from '../common/buttons'

const METER_FLOOR_DB = -60
const METER_YELLOW_DB = -18
const METER_RED_DB = -6

const meterColor = (db: number): string =>
  db >= METER_RED_DB ? 'var(--color-stop)' : db >= METER_YELLOW_DB ? 'var(--color-warn)' : 'var(--color-go)'

/** Medidor do canal (nível antes do volume e do Cortar): escreve direto no DOM, sem re-render. */
function InputMeter({ id, active }: { id: string; active: boolean }) {
  const fillRef = useRef<HTMLSpanElement>(null)
  const reading = useRef<InputMeterReading>({ rms: 0, peak: 0 })
  const shownColor = useRef('')

  useFrame(() => {
    const fill = fillRef.current
    if (!fill) return
    const open = active && AudioEngine.get().inputs.readMeter(id, reading.current)
    const db = open ? linToDb(reading.current.peak) : METER_FLOOR_DB
    fill.style.transform = `scaleX(${meterPosition(db, METER_FLOOR_DB)})`
    const color = meterColor(db)
    if (color !== shownColor.current) {
      shownColor.current = color
      fill.style.backgroundColor = color
    }
  })

  return (
    <span aria-hidden className="relative h-2 w-16 shrink-0 overflow-hidden rounded-full bg-base">
      <span ref={fillRef} className="absolute inset-0 origin-left" style={{ transform: 'scaleX(0)' }} />
    </span>
  )
}

/** Uma entrada: nome, medidor, fader com %, Cortar e (modo edição) o lápis. Caída, mostra o motivo e como religar. */
export function InputChannelRow({ channel, editing }: { channel: InputChannelState; editing: boolean }) {
  const problem = channel.connection === 'desconectado' || channel.connection === 'erro'
  const monoPick = channel.channel === 1 && channel.deviceChannels === 1

  return (
    <li className="rounded-lg border border-line bg-panel-2 px-2.5 py-1.5">
      <div className="flex items-center gap-2">
        <span
          title={problem ? (channel.error ?? 'Aparelho desconectado') : channel.deviceLabel}
          className={`min-w-0 flex-1 basis-16 truncate font-display text-[1rem] font-semibold ${problem ? 'text-stop' : ''}`}
        >
          {channel.name}
        </span>
        <InputMeter id={channel.id} active={channel.connection === 'ok'} />
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.01}
          value={channel.volume}
          aria-label={`Volume de ${channel.name}`}
          onChange={(event) => setInputVolume(channel.id, Number(event.target.value))}
          className="w-24 min-w-0 shrink"
        />
        <span className="w-10 text-right font-mono text-xs tabular-nums text-dim">{Math.round(channel.volume * 100)}%</span>
        <TextButton
          tone={channel.cut ? 'stop' : 'go'}
          title={channel.cut ? `Soltar ${channel.name}` : `Cortar ${channel.name}`}
          onClick={() => setInputCut(channel.id, !channel.cut)}
        >
          {channel.cut ? 'Cortado' : 'Cortar'}
        </TextButton>
        {editing && (
          <IconButton
            label={`Editar ${channel.name}`}
            onClick={() => useUiStore.getState().openInputDialog({ kind: 'edit', channelId: channel.id })}
          >
            <Pencil size={15} aria-hidden />
          </IconButton>
        )}
      </div>
      {problem && (
        <div className="mt-1 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-xs text-stop" title={channel.error ?? undefined}>
            {channel.connection === 'erro' ? (channel.error ?? 'Não foi possível abrir o aparelho.') : 'Aparelho desconectado.'}
          </p>
          {channel.connection === 'erro' && (
            <TextButton tone="warn" onClick={() => swapInputDevice(channel.id, channel.deviceId, channel.channel)}>
              Tentar de novo
            </TextButton>
          )}
          <TextButton tone="warn" onClick={() => useUiStore.getState().openInputDialog({ kind: 'swap', channelId: channel.id })}>
            Trocar aparelho
          </TextButton>
        </div>
      )}
      {monoPick && <p className="mt-1 text-xs text-warn">O aparelho é mono: use o canal 1.</p>}
    </li>
  )
}
