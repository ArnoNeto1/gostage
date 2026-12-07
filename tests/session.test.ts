import { afterEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio/AudioEngine'
import * as db from '../src/persistence/db'
import { loadMachinePreferences } from '../src/services/session'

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
})
