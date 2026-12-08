import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InputConnection, InputMeterReading } from '../src/audio/types'
import { DEFAULT_VOICE_DUCK, type VoiceDuckConfig } from '../src/audio/voiceGate'
import { setVoiceDuck, startVoiceDuck, type VoiceDuckDeps } from '../src/app/voiceDuck'
import { saveVoiceDuck } from '../src/services/voiceDuckPreferences'
import { useVoiceStore } from '../src/store/voiceStore'

vi.mock('../src/services/voiceDuckPreferences', () => ({ saveVoiceDuck: vi.fn() }))

const VOZ = 0.1 // −20 dBFS
const SILENCIO = 0.001 // −60 dBFS

interface FakeInput {
  id: string
  connection: InputConnection
  rms: number
  throws?: boolean
}

let inputs: FakeInput[]
let setAutoDuck: ReturnType<typeof vi.fn<(on: boolean) => void>>
let stop: (() => void) | null = null

const ligada = (over: Partial<VoiceDuckConfig> = {}): VoiceDuckConfig => ({ ...DEFAULT_VOICE_DUCK, enabled: true, ...over })

function start(): void {
  const deps: Partial<VoiceDuckDeps> = {
    channels: () => inputs,
    readMeter: (id: string, out: InputMeterReading) => {
      const input = inputs.find((i) => i.id === id)
      if (!input) return false
      if (input.throws) throw new Error('falha no medidor')
      out.rms = input.rms
      out.peak = input.rms
      return true
    },
    setAutoDuck,
    now: () => Date.now(),
  }
  stop = startVoiceDuck(deps)
}

beforeEach(() => {
  vi.useFakeTimers()
  inputs = []
  setAutoDuck = vi.fn<(on: boolean) => void>()
  useVoiceStore.setState({ configs: {}, voiced: {} }, true)
})

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
})

describe('laço da voz', () => {
  it('entrada ligada com voz: setAutoDuck(true) uma vez; silêncio de 1,5 s: setAutoDuck(false)', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(1000)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    inputs[0].rms = SILENCIO
    vi.advanceTimersByTime(1400)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    vi.advanceTimersByTime(200)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    vi.advanceTimersByTime(2000)
    expect(setAutoDuck).toHaveBeenCalledTimes(2)
  })

  it('entrada desligada, aguardando ou com erro: não conta', () => {
    inputs = [
      { id: 'off', connection: 'ok', rms: VOZ },
      { id: 'wait', connection: 'aguardando', rms: VOZ },
      { id: 'err', connection: 'erro', rms: VOZ },
      { id: 'gone', connection: 'desconectado', rms: VOZ },
      { id: 'semConfig', connection: 'ok', rms: VOZ },
    ]
    useVoiceStore.setState({ configs: { off: ligada({ enabled: false }), wait: ligada(), err: ligada(), gone: ligada() } })
    start()
    vi.advanceTimersByTime(2000)
    expect(setAutoDuck).not.toHaveBeenCalled()
    expect(Object.values(useVoiceStore.getState().voiced).some(Boolean)).toBe(false)
  })

  it('duas entradas: só desliga quando as duas param', () => {
    inputs = [
      { id: 'a', connection: 'ok', rms: VOZ },
      { id: 'b', connection: 'ok', rms: VOZ },
    ]
    useVoiceStore.setState({ configs: { a: ligada(), b: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    inputs[0].rms = SILENCIO
    vi.advanceTimersByTime(3000)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    inputs[1].rms = SILENCIO
    vi.advanceTimersByTime(1600)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
  })

  it('entrada removida no meio da voz: desliga e não fica preso', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    inputs = []
    vi.advanceTimersByTime(100)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    // Volta com o mesmo id e em silêncio: o detector começou do zero.
    inputs = [{ id: 'mic', connection: 'ok', rms: SILENCIO }]
    vi.advanceTimersByTime(1000)
    expect(setAutoDuck).toHaveBeenCalledTimes(2)
  })

  it('entrada que perde a conexão ou é desligada no meio da voz: desliga na hora', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    inputs[0].connection = 'desconectado'
    vi.advanceTimersByTime(100)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    inputs[0].connection = 'ok'
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false], [true]])
    useVoiceStore.setState({ configs: { mic: ligada({ enabled: false }) } })
    vi.advanceTimersByTime(100)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  it('readMeter que lança numa entrada: as outras seguem', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    inputs = [
      { id: 'quebrada', connection: 'ok', rms: VOZ, throws: true },
      { id: 'boa', connection: 'ok', rms: VOZ },
    ]
    useVoiceStore.setState({ configs: { quebrada: ligada(), boa: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    expect(useVoiceStore.getState().voiced).toEqual({ quebrada: false, boa: true })
    inputs[1].rms = SILENCIO
    vi.advanceTimersByTime(1600)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    error.mockRestore()
  })

  it('voiced no store muda só na troca de estado', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: SILENCIO }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    const seen: Record<string, boolean>[] = []
    const unsubscribe = useVoiceStore.subscribe((s, prev) => {
      if (s.voiced !== prev.voiced) seen.push(s.voiced)
    })
    start()
    vi.advanceTimersByTime(1000)
    expect(seen).toEqual([{ mic: false }])
    inputs[0].rms = VOZ
    vi.advanceTimersByTime(1000)
    expect(seen).toEqual([{ mic: false }, { mic: true }])
    inputs[0].rms = SILENCIO
    vi.advanceTimersByTime(3000)
    expect(seen).toEqual([{ mic: false }, { mic: true }, { mic: false }])
    unsubscribe()
  })

  it('parar: o laço some e o automático é solto', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    stop?.()
    stop = null
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    vi.advanceTimersByTime(1000)
    expect(setAutoDuck).toHaveBeenCalledTimes(2)
  })
})

describe('setVoiceDuck', () => {
  it('junta o pedaço na config da entrada, valida e grava todas', () => {
    useVoiceStore.setState({ configs: { a: ligada() } })
    setVoiceDuck('b', { enabled: true, thresholdDb: -5 })
    const configs = useVoiceStore.getState().configs
    expect(configs.a).toEqual(ligada())
    expect(configs.b).toEqual({ enabled: true, thresholdDb: -10, holdSeconds: 1.5 })
    expect(saveVoiceDuck).toHaveBeenCalledWith(configs)
  })
})
