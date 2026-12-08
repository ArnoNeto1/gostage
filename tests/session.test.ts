import { afterEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import * as db from '../src/persistence/db'
import { loadMachinePreferences } from '../src/services/session'
import { useVoiceStore } from '../src/store/voiceStore'

// Uma leitura das teclas que falha não pode pular a restauração da saída de áudio e do fone da prévia.

const engine = AudioEngine.get()

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadMachinePreferences', () => {
  it('a leitura das teclas falha: a saída de áudio e o fone da prévia ainda voltam', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const real = db.getKv
    vi.spyOn(db, 'getKv').mockImplementation(async (key: Parameters<typeof real>[0]) => {
      if (key === 'keymap') throw new Error('banco fora')
      if (key === 'outputDeviceId') return 'saida-1'
      if (key === 'outputDeviceLabel') return 'Caixas'
      return real(key)
    })
    const select = vi.spyOn(engine.outputs, 'select').mockResolvedValue(undefined as never)
    const volume = vi.spyOn(engine.preview, 'setVolume').mockImplementation(() => undefined)
    await loadMachinePreferences()
    expect(select).toHaveBeenCalledWith('saida-1', 'Caixas')
    expect(volume).toHaveBeenCalled()
  })

  it('abaixar com a voz: a configuração guardada vai para a store', async () => {
    useVoiceStore.setState({ configs: {} })
    const real = db.getKv
    vi.spyOn(db, 'getKv').mockImplementation(async (key: Parameters<typeof real>[0]) => {
      if (key === 'voiceDuck') return { mic: { enabled: true, thresholdDb: -30, holdSeconds: 2 } }
      return real(key)
    })
    await loadMachinePreferences()
    expect(useVoiceStore.getState().configs).toEqual({ mic: { enabled: true, thresholdDb: -30, holdSeconds: 2 } })
  })

  it('abaixar com a voz: leitura que falha não derruba as preferências', async () => {
    useVoiceStore.setState({ configs: {} })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const real = db.getKv
    vi.spyOn(db, 'getKv').mockImplementation(async (key: Parameters<typeof real>[0]) => {
      if (key === 'voiceDuck') throw new Error('banco fora')
      return real(key)
    })
    await expect(loadMachinePreferences()).resolves.toBeUndefined()
    expect(useVoiceStore.getState().configs).toEqual({})
    expect(error).toHaveBeenCalled()
  })

  it('abaixar com a voz: a mesa de entradas falha e a voz ainda carrega', async () => {
    useVoiceStore.setState({ configs: {}, loaded: false })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const real = db.getKv
    vi.spyOn(db, 'getKv').mockImplementation(async (key: Parameters<typeof real>[0]) => {
      if (key === 'inputChannels') throw new Error('banco fora')
      if (key === 'voiceDuck') return { mic: { enabled: true, thresholdDb: -30, holdSeconds: 2 } }
      return real(key)
    })
    await loadMachinePreferences().catch(() => undefined)
    expect(useVoiceStore.getState().configs).toEqual({ mic: { enabled: true, thresholdDb: -30, holdSeconds: 2 } })
  })

  it('abaixar com a voz: a primeira preferência falha e a voz ainda carrega', async () => {
    useVoiceStore.setState({ configs: {}, loaded: false })
    const real = db.getKv
    vi.spyOn(db, 'getKv').mockImplementation(async (key: Parameters<typeof real>[0]) => {
      if (key === 'presenterRemote') throw new Error('banco fora')
      if (key === 'voiceDuck') return { mic: { enabled: true, thresholdDb: -30, holdSeconds: 2 } }
      return real(key)
    })
    await expect(loadMachinePreferences()).rejects.toThrow('banco fora')
    expect(useVoiceStore.getState().configs).toEqual({ mic: { enabled: true, thresholdDb: -30, holdSeconds: 2 } })
  })
})
