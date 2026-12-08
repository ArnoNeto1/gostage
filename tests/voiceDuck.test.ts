import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InputConnection, InputMeterReading } from '../src/audio/types'
import { DEFAULT_VOICE_DUCK, type VoiceDuckConfig } from '../src/audio/voiceGate'
import { loadVoiceDuckConfigs, setVoiceDuck, startVoiceDuck, turnOffVoiceDuck, type VoiceDuckDeps } from '../src/app/voiceDuck'
import { useUiStore } from '../src/store/uiStore'
import { saveVoiceDuck } from '../src/services/voiceDuckPreferences'
import { useVoiceStore } from '../src/store/voiceStore'

vi.mock('../src/services/voiceDuckPreferences', () => ({ saveVoiceDuck: vi.fn(), loadVoiceDuck: vi.fn() }))

const VOZ = 0.1 // −20 dBFS
const SILENCIO = 0.001 // −60 dBFS

interface FakeInput {
  id: string
  connection: InputConnection
  rms: number
  throws?: boolean
  closed?: boolean
}

let inputs: FakeInput[]
let setAutoDuck: ReturnType<typeof vi.fn<(on: boolean) => void>>
let stop: (() => void) | null = null
/** Motor fixo dos testes (o laço só avisa de novo quando ele muda). */
const ENGINE = {}

const ligada = (over: Partial<VoiceDuckConfig> = {}): VoiceDuckConfig => ({ ...DEFAULT_VOICE_DUCK, enabled: true, ...over })

function start(extra: Partial<VoiceDuckDeps> = {}): void {
  const deps: Partial<VoiceDuckDeps> = {
    channels: () => inputs,
    readMeter: (id: string, out: InputMeterReading) => {
      const input = inputs.find((i) => i.id === id)
      if (!input || input.closed) return false
      if (input.throws) throw new Error('falha no medidor')
      out.rms = input.rms
      out.peak = input.rms
      return true
    },
    setAutoDuck,
    now: () => Date.now(),
    engine: () => ENGINE,
    ...extra,
  }
  stop = startVoiceDuck(deps)
}

beforeEach(() => {
  vi.useFakeTimers()
  inputs = []
  setAutoDuck = vi.fn<(on: boolean) => void>()
  useVoiceStore.setState({ configs: {}, voiced: {}, loaded: true }, true)
  vi.mocked(saveVoiceDuck).mockClear()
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

  it('entrada que perde a conexão no meio da voz: conta como silêncio (sobe só depois do tempo de espera)', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    inputs[0].connection = 'desconectado'
    vi.advanceTimersByTime(1000)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    // Volta antes do tempo de espera: a música nem sobe (USB que pisca não faz sobe-desce).
    inputs[0].connection = 'ok'
    vi.advanceTimersByTime(1000)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    // Cai de novo e fica fora: sobe depois de 1,5 s.
    inputs[0].connection = 'aguardando'
    vi.advanceTimersByTime(1400)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    vi.advanceTimersByTime(200)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
  })

  it('entrada desligada no meio da voz: desliga na hora', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    useVoiceStore.setState({ configs: { mic: ligada({ enabled: false }) } })
    vi.advanceTimersByTime(50)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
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

describe('laço à prova de erro', () => {
  it('readMeter devolve false (entrada fechada): conta como silêncio, com o tempo de espera', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    inputs[0].closed = true
    vi.advanceTimersByTime(1000)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    // Reabre com voz antes do tempo: segue abaixado, sem sobe-desce.
    inputs[0].closed = false
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    inputs[0].closed = true
    vi.advanceTimersByTime(1600)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    // Fechada desde o início, sem voz antes: nunca liga.
    vi.advanceTimersByTime(2000)
    expect(setAutoDuck).toHaveBeenCalledTimes(2)
  })

  it('setAutoDuck que lança: tenta de novo no próximo tick (não perde a troca)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    let fail = true
    setAutoDuck.mockImplementation(() => {
      if (fail) throw new Error('motor ocupado')
    })
    start()
    vi.advanceTimersByTime(300)
    const tries = setAutoDuck.mock.calls.length
    expect(tries).toBeGreaterThan(1)
    expect(error).toHaveBeenCalledTimes(1)
    fail = false
    vi.advanceTimersByTime(50)
    expect(setAutoDuck).toHaveBeenCalledTimes(tries + 1)
    vi.advanceTimersByTime(500)
    expect(setAutoDuck).toHaveBeenCalledTimes(tries + 1)
    error.mockRestore()
  })

  it('channels() que lança: registra uma vez e o laço segue', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let broken = true
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start({
      channels: () => {
        if (broken) throw new Error('mesa fora')
        return inputs
      },
    })
    vi.advanceTimersByTime(500)
    expect(error).toHaveBeenCalledTimes(1)
    expect(setAutoDuck).not.toHaveBeenCalled()
    broken = false
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    error.mockRestore()
  })

  it('ligar duas vezes: o segundo para o primeiro (um laço só)', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    const first = vi.fn<(on: boolean) => void>()
    const stopFirst = startVoiceDuck({
      channels: () => inputs,
      readMeter: (_id, out) => {
        out.rms = VOZ
        return true
      },
      setAutoDuck: first,
      now: () => Date.now(),
      engine: () => ENGINE,
    })
    start()
    vi.advanceTimersByTime(500)
    expect(first).not.toHaveBeenCalled()
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    // Parar o antigo depois não derruba o novo.
    stopFirst()
    vi.advanceTimersByTime(100)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    expect(useVoiceStore.getState().voiced).toEqual({ mic: true })
  })
})

describe('motor novo e religar', () => {
  it('motor trocado (descartado e criado de novo) no meio da voz: avisa o motor novo', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    let engine: object = {}
    start({ engine: () => engine })
    vi.advanceTimersByTime(500)
    expect(setAutoDuck.mock.calls).toEqual([[true]])
    engine = {}
    vi.advanceTimersByTime(50)
    expect(setAutoDuck.mock.calls).toEqual([[true], [true]])
    vi.advanceTimersByTime(500)
    expect(setAutoDuck).toHaveBeenCalledTimes(2)
  })

  it('motor trocado sem voz: nada a avisar', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: SILENCIO }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    let engine: object = {}
    start({ engine: () => engine })
    vi.advanceTimersByTime(200)
    engine = {}
    vi.advanceTimersByTime(200)
    expect(setAutoDuck).not.toHaveBeenCalled()
  })

  it('parar e ligar de novo: começa limpo (avisa a voz ao motor outra vez)', () => {
    inputs = [{ id: 'mic', connection: 'ok', rms: VOZ }]
    useVoiceStore.setState({ configs: { mic: ligada() } })
    start()
    vi.advanceTimersByTime(500)
    stop?.()
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    expect(useVoiceStore.getState().voiced).toEqual({})
    start()
    vi.advanceTimersByTime(100)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false]])
    vi.advanceTimersByTime(200)
    expect(setAutoDuck.mock.calls).toEqual([[true], [false], [true]])
  })
})

describe('carregar a configuração', () => {
  it('mudança antes da leitura: não grava no disco antes; depois grava tudo junto', async () => {
    useVoiceStore.setState({ configs: {}, loaded: false })
    setVoiceDuck('b', { enabled: true })
    vi.advanceTimersByTime(1000)
    expect(saveVoiceDuck).not.toHaveBeenCalled()
    await loadVoiceDuckConfigs(async () => ({ a: ligada({ thresholdDb: -30 }), b: ligada({ thresholdDb: -20 }) }))
    const configs = useVoiceStore.getState().configs
    expect(configs).toEqual({ a: ligada({ thresholdDb: -30 }), b: ligada() })
    expect(useVoiceStore.getState().loaded).toBe(true)
    expect(saveVoiceDuck).toHaveBeenCalledTimes(1)
    expect(saveVoiceDuck).toHaveBeenCalledWith(configs)
  })

  it('sem mudança antes da leitura: só carrega, não grava', async () => {
    useVoiceStore.setState({ configs: {}, loaded: false })
    await loadVoiceDuckConfigs(async () => ({ a: ligada() }))
    expect(useVoiceStore.getState().configs).toEqual({ a: ligada() })
    expect(saveVoiceDuck).not.toHaveBeenCalled()
  })

  it('leitura que falha: registra, não lança, e libera a gravação', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    useVoiceStore.setState({ configs: {}, loaded: false })
    await expect(
      loadVoiceDuckConfigs(async () => {
        throw new Error('banco fora')
      }),
    ).resolves.toBeUndefined()
    expect(error).toHaveBeenCalled()
    expect(useVoiceStore.getState().loaded).toBe(true)
    error.mockRestore()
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

describe('selo "voz" desliga a entrada', () => {
  it('turnOffVoiceDuck: desliga a chave, mantém o resto e avisa', () => {
    const pushToast = vi.spyOn(useUiStore.getState(), 'pushToast').mockImplementation(() => undefined)
    useVoiceStore.setState({ configs: { mic: ligada({ thresholdDb: -30 }) } })
    turnOffVoiceDuck('mic', 'Celebrante')
    expect(useVoiceStore.getState().configs.mic).toEqual(ligada({ enabled: false, thresholdDb: -30 }))
    expect(saveVoiceDuck).toHaveBeenCalledTimes(1)
    expect(pushToast).toHaveBeenCalledWith('info', 'Abaixar pela voz desligado em Celebrante')
    pushToast.mockRestore()
  })
})
