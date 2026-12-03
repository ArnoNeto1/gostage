import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OutputRouter } from '../src/audio/outputDevices'
import type { EngineNotice } from '../src/audio/types'

interface Dev {
  deviceId: string
  label: string
  groupId: string
  kind: 'audiooutput'
}
const dev = (deviceId: string, label: string, groupId: string): Dev => ({ deviceId, label, groupId, kind: 'audiooutput' })

/** Lista do Chrome: apelido "Padrão - X" + os aparelhos reais. */
const lista = (padrao: 'spk' | 'usb', rotulos = true): Dev[] => {
  const nomes = { spk: 'Alto-falantes (Realtek)', usb: 'Microfone USB' }
  const grupos = { spk: 'g1', usb: 'g2' }
  const l = rotulos ? (s: string) => s : () => ''
  return [
    dev('default', l(`Padrão - ${nomes[padrao]}`), grupos[padrao]),
    dev('spk', l(nomes.spk), 'g1'),
    dev('usb', l(nomes.usb), 'g2'),
  ]
}

function montar(inicial: Dev[]) {
  let devices = inicial
  let onChange: () => void = () => {}
  const media = {
    enumerateDevices: vi.fn(async () => devices),
    addEventListener: vi.fn((_t: string, fn: () => void) => {
      onChange = fn
    }),
    removeEventListener: vi.fn(),
  }
  vi.stubGlobal('navigator', { mediaDevices: media })
  vi.stubGlobal('AudioContext', class { setSinkId() {} })
  const sinks: string[] = []
  const ctx = { setSinkId: vi.fn(async (id: string) => void sinks.push(id)) } as unknown as AudioContext
  const notices: Array<[EngineNotice['level'], string]> = []
  const router = new OutputRouter({
    getContext: () => ctx,
    onChange: () => {},
    notice: (level, message) => notices.push([level, message]),
  })
  return {
    router,
    sinks,
    notices,
    mudar: async (novo: Dev[]) => {
      devices = novo
      onChange()
      await new Promise((r) => setTimeout(r, 0))
    },
  }
}

describe('OutputRouter: Padrão do sistema fixado', () => {
  beforeEach(() => vi.useRealTimers())
  afterEach(() => vi.unstubAllGlobals())

  it('Padrão do sistema fixa o aparelho real na ativação', async () => {
    const { router, sinks } = montar(lista('spk'))
    await router.attach()
    expect(sinks).toEqual(['spk'])
    expect(router.snapshot.activeDeviceId).toBe('spk')
    expect(router.snapshot.deviceId).toBe('')
  })

  it('troca da padrão do Windows avisa e não segue', async () => {
    const { router, sinks, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(lista('usb'))
    expect(sinks).toEqual(['spk'])
    expect(router.snapshot.activeDeviceId).toBe('spk')
    expect(notices).toEqual([
      [
        'warning',
        'O Windows trocou a saída padrão para Microfone USB. O GoStage continua em Alto-falantes (Realtek); para trocar, use Ajustes de áudio.',
      ],
    ])
  })

  it('o aviso não se repete no devicechange seguinte sem nova troca', async () => {
    const { router, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(lista('usb'))
    await mudar(lista('usb'))
    expect(notices).toHaveLength(1)
  })

  it('aparelho fixado sumiu: cai na nova padrão com aviso de erro', async () => {
    const { router, sinks, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar([dev('default', 'Padrão - Microfone USB', 'g2'), dev('usb', 'Microfone USB', 'g2')])
    expect(notices).toEqual([['error', 'SAÍDA DE ÁUDIO DESCONECTADA — tocando na saída padrão do sistema']])
    expect(sinks).toEqual(['spk', 'usb'])
    expect(router.snapshot.activeDeviceId).toBe('usb')
  })

  it("sem nomes: setSinkId('') como hoje", async () => {
    const { router, sinks, notices, mudar } = montar(lista('spk', false))
    await router.attach()
    expect(sinks).toEqual([''])
    expect(router.snapshot.activeDeviceId).toBe('')
    await mudar(lista('usb', false))
    expect(sinks).toEqual([''])
    expect(notices).toEqual([])
  })

  it('saída escolhida (id real) continua como hoje', async () => {
    const { router, sinks, notices, mudar } = montar(lista('spk'))
    await router.select('usb')
    await router.attach()
    expect(sinks).toEqual(['usb', 'usb'])
    expect(router.snapshot.activeDeviceId).toBe('usb')
    await mudar(lista('usb'))
    expect(notices).toEqual([])
  })
})
