import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteKv, getKv, setKv } from '../src/persistence/db'
import { DEFAULT_VOICE_DUCK } from '../src/audio/voiceGate'
import { flushVoiceDuck, loadVoiceDuck, saveVoiceDuck } from '../src/services/voiceDuckPreferences'

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await deleteKv('voiceDuck')
})
afterEach(() => vi.useRealTimers())

describe('voiceDuckPreferences', () => {
  it('salvar e carregar devolve as mesmas configurações; id com config inválida vira padrão', async () => {
    const a = { enabled: true, thresholdDb: -35, holdSeconds: 2 }
    saveVoiceDuck({ mic1: a })
    await flushVoiceDuck()
    expect(await loadVoiceDuck()).toEqual({ mic1: a })
    await setKv('voiceDuck', { mic1: a, mic2: 'lixo' })
    expect(await loadVoiceDuck()).toEqual({ mic1: a, mic2: DEFAULT_VOICE_DUCK })
    await setKv('voiceDuck', 7)
    expect(await loadVoiceDuck()).toEqual({})
  })

  it('agrupa a gravação em 400 ms', async () => {
    saveVoiceDuck({ x: { ...DEFAULT_VOICE_DUCK, enabled: true } })
    expect(await getKv('voiceDuck')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(400)
    await flushVoiceDuck()
    expect(await getKv('voiceDuck')).toBeDefined()
  })

  it('duas gravações seguidas: vale a última', async () => {
    saveVoiceDuck({ a: { ...DEFAULT_VOICE_DUCK, thresholdDb: -30 } })
    saveVoiceDuck({ a: { ...DEFAULT_VOICE_DUCK, thresholdDb: -20 } })
    await flushVoiceDuck()
    expect((await loadVoiceDuck()).a?.thresholdDb).toBe(-20)
  })

  it('kv com lista vira vazio; chave __proto__ é ignorada', async () => {
    await setKv('voiceDuck', [1, 2])
    expect(Object.keys(await loadVoiceDuck())).toEqual([])
    await setKv('voiceDuck', JSON.parse('{"__proto__":{"enabled":true},"ok":{"enabled":true}}'))
    const r = await loadVoiceDuck()
    expect(Object.keys(r)).toEqual(['ok'])
    expect(({} as Record<string, unknown>).enabled).toBeUndefined()
  })
})
