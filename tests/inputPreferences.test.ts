import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import { deleteKv, getKv, setKv } from '../src/persistence/db'
import * as db from '../src/persistence/db'
import { flushInputPreferences, loadInputChannels } from '../src/services/inputPreferences'
import { cfg } from './fakeInputAudio'

const writesSettled = (): Promise<void> => flushInputPreferences()

// Preferências da máquina: carregar sanitizado e gravar agrupado (uma escrita por janela de 400 ms).

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await deleteKv('inputChannels')
  AudioEngine.get().inputs.onConfigChange(null)
  AudioEngine.get().inputs.load([])
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('loadInputChannels', () => {
  it('lixo no kv vira configuração limpa', async () => {
    await setKv('inputChannels', 'lixo')
    await loadInputChannels()
    expect(AudioEngine.get().inputs.snapshot.channels).toEqual([])
    await setKv('inputChannels', [null, { id: '' }, 5])
    await loadInputChannels()
    expect(AudioEngine.get().inputs.snapshot.channels).toEqual([])
  })

  it('carrega o que estava guardado, cortado e aguardando (nada abre antes da ativação)', async () => {
    await setKv('inputChannels', [cfg('a', 'mic'), cfg('b', 'usb', 1, 0.5)])
    await loadInputChannels()
    const ch = AudioEngine.get().inputs.snapshot.channels
    expect(ch.map((c) => c.id)).toEqual(['a', 'b'])
    expect(ch.every((c) => c.cut && c.connection === 'aguardando')).toBe(true)
  })
})

describe('gravação agrupada', () => {
  it('10 mudanças em 100 ms viram 1 escrita, com o último estado', async () => {
    await loadInputChannels()
    const id = AudioEngine.get().inputs.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })!
    const spy = vi.spyOn(db, 'setKv')
    for (let i = 1; i <= 10; i++) {
      AudioEngine.get().inputs.setVolume(id, i / 10)
      vi.advanceTimersByTime(10)
    }
    expect(spy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(400)
    await flushInputPreferences()
    expect(spy).toHaveBeenCalledTimes(1)
    const saved = (await getKv('inputChannels')) as { volume: number }[]
    expect(saved[0]?.volume).toBe(1)
  })

  it('o evento pagehide grava já o que está pendente', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    await loadInputChannels()
    AudioEngine.get().inputs.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })
    const spy = vi.spyOn(db, 'setKv')
    win.dispatchEvent(new Event('pagehide'))
    await new Promise((r) => setImmediate(r)) // sem avançar o relógio: só o pagehide pode ter gravado
    expect(spy).toHaveBeenCalledTimes(1)
    await writesSettled()
    expect(((await getKv('inputChannels')) as unknown[]).length).toBe(1)
  })

  it('gravar não recarrega a mesa (sem eco kv → load)', async () => {
    await loadInputChannels()
    const load = vi.spyOn(AudioEngine.get().inputs, 'load')
    AudioEngine.get().inputs.addChannel({ deviceId: 'mic', channel: 0, name: 'Voz' })
    vi.advanceTimersByTime(500)
    await flushInputPreferences()
    expect(load).not.toHaveBeenCalled()
  })
})
