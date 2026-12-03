import { Pencil } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { INPUT_VOLUME_MAX } from '../../audio/constants'
import { linToDb, meterPosition } from '../../audio/metering'
import type { InputChannelState, InputMeterReading } from '../../audio/types'
import { setInputCut, setInputVolume, swapInputDevice } from '../../app/inputActions'
import { useFrame } from '../../hooks/useFrame'
import { useUiStore } from '../../store/uiStore'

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

  // Encolhe antes do nome em telas estreitas (a coluna da direita tem ~370 px em 1024).
  return (
    <span aria-hidden className="relative h-2 w-8 shrink-0 overflow-hidden rounded-full bg-base xl:w-12 2xl:w-16">
      <span ref={fillRef} className="absolute inset-0 origin-left" style={{ transform: 'scaleX(0)' }} />
    </span>
  )
}

const TONE = {
  go: 'border-go/50 bg-go/10 text-go hover:bg-go/20',
  warn: 'border-warn/50 bg-warn/10 text-warn hover:bg-warn/20',
  stop: 'border-stop/50 bg-stop/10 text-stop hover:bg-stop/20',
}

/** Botão da 2ª linha do canal caído: baixo, para a linha ficar compacta; o texto nunca quebra. */
function RowButton({ tone, onClick, children }: { tone: keyof typeof TONE; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-6 shrink-0 items-center whitespace-nowrap rounded-md border px-2 text-xs font-semibold transition-colors ${TONE[tone]}`}
    >
      {children}
    </button>
  )
}

/** Uma entrada: nome, medidor, fader com %, Cortar e (modo edição) o lápis. Caída, mostra o motivo e como religar. */
export function InputChannelRow({ channel, editing }: { channel: InputChannelState; editing: boolean }) {
  const problem = channel.connection === 'desconectado' || channel.connection === 'erro'
  const monoPick = channel.channel === 1 && channel.deviceChannels === 1
  const cutLabel = channel.cut ? `Soltar ${channel.name}` : `Cortar ${channel.name}`

  return (
    <li className="rounded-lg border border-line bg-panel-2 px-2">
      {/* Uma altura só (32 px com a borda): 4 canais cabem com a mesa de efeitos à vista em 1366×700. */}
      <div className="flex h-7.5 items-center gap-1.5">
        <span
          title={channel.name}
          className={`min-w-0 flex-1 truncate font-display text-[1rem] font-semibold ${problem ? 'text-stop' : ''}`}
        >
          {channel.name}
        </span>
        <InputMeter id={channel.id} active={channel.connection === 'ok'} />
        <input
          type="range"
          min={0}
          max={INPUT_VOLUME_MAX}
          step={0.01}
          value={channel.volume}
          aria-label={`Volume de ${channel.name}`}
          onChange={(event) => setInputVolume(channel.id, Number(event.target.value))}
          className="w-14 min-w-0 shrink xl:w-20 2xl:w-28"
        />
        <span className="hidden w-9 shrink-0 text-right font-mono text-xs tabular-nums text-dim xl:inline">
          {Math.round(channel.volume * 100)}%
        </span>
        <button
          type="button"
          aria-pressed={channel.cut}
          aria-label={cutLabel}
          title={cutLabel}
          onClick={() => setInputCut(channel.id, !channel.cut)}
          className={`h-7.5 w-[5.25rem] shrink-0 whitespace-nowrap rounded-md border text-sm font-semibold transition-colors ${
            channel.cut ? TONE.stop : TONE.go
          }`}
        >
          {channel.cut ? 'Cortado' : 'Cortar'}
        </button>
        {editing && (
          <button
            type="button"
            aria-label={`Editar ${channel.name}`}
            title={`Editar ${channel.name}`}
            onClick={() => useUiStore.getState().openInputDialog({ kind: 'edit', channelId: channel.id })}
            className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-md border border-line bg-panel text-ink transition-colors hover:border-line-strong"
          >
            <Pencil size={14} aria-hidden />
          </button>
        )}
      </div>
      {problem && (
        <div className="flex items-center gap-1.5 pb-1">
          <p className="min-w-0 flex-1 truncate text-xs text-stop" title={channel.error ?? undefined}>
            {channel.connection === 'erro' ? (channel.error ?? 'Não foi possível abrir o aparelho.') : 'Aparelho desconectado.'}
          </p>
          {channel.connection === 'erro' && (
            <RowButton tone="warn" onClick={() => swapInputDevice(channel.id, channel.deviceId, channel.channel)}>
              Tentar de novo
            </RowButton>
          )}
          <RowButton tone="warn" onClick={() => useUiStore.getState().openInputDialog({ kind: 'swap', channelId: channel.id })}>
            Trocar aparelho
          </RowButton>
        </div>
      )}
      {monoPick && <p className="pb-1 text-xs text-warn">O aparelho é mono: use o canal 1.</p>}
    </li>
  )
}
