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
  let adiado: { id: string; soltar: () => void } | null = null
  let preso: string | null = null
  let falha: string | null = null
  const presos: Array<() => void> = []
  const ctx = {
    setSinkId: vi.fn(async (id: string) => {
      sinks.push(id)
      if (falha === id) throw new DOMException(`AudioContext.setSinkId(): failed: ${id} is not found.`, 'NotFoundError')
      if (preso === id) await new Promise<void>((r) => presos.push(r))
      if (adiado?.id === id) {
        const h = adiado
        adiado = null
        await new Promise<void>((r) => (h.soltar = r))
      }
    }),
  } as unknown as AudioContext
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
    /** O próximo setSinkId(id) só termina quando `soltar()` for chamado. */
    adiar: (id: string) => {
      adiado = { id, soltar: () => {} }
      const h = adiado
      return () => h.soltar()
    },
    /** Todo setSinkId(id) daqui em diante fica preso até o teste chamar o soltar dele em `presos`. */
    segurar: (id: string) => {
      preso = id
    },
    presos,
    /** setSinkId(id) passa a falhar, como com o aparelho desligado. */
    falhar: (id: string) => {
      falha = id
    },
    definir: (novo: Dev[]) => {
      devices = novo
    },
    emitir: () => onChange(),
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
    expect(notices).toEqual([['error', 'Alto-falantes (Realtek) foi desligado. Tocando na saída padrão do Windows.']])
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

  const semSpk = (): Dev[] => [dev('default', 'Padrão - Microfone USB', 'g2'), dev('usb', 'Microfone USB', 'g2')]

  it('aparelho fixado que caiu volta ao reaparecer, com aviso', async () => {
    const { router, sinks, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(semSpk())
    expect(router.snapshot.missing).toBe(true)
    await mudar(lista('spk'))
    expect(sinks).toEqual(['spk', 'usb', 'spk'])
    expect(router.snapshot).toMatchObject({ activeDeviceId: 'spk', missing: false })
    expect(notices.map((n) => n[1])).toEqual([
      'Alto-falantes (Realtek) foi desligado. Tocando na saída padrão do Windows.',
      'Alto-falantes (Realtek) voltou.',
    ])
  })

  it('dois devicechange sem await dão um aviso só e um setSinkId', async () => {
    const { router, notices, sinks, definir, emitir } = montar(lista('spk'))
    await router.attach()
    definir(semSpk())
    emitir()
    emitir()
    await new Promise((r) => setTimeout(r, 0))
    expect(notices.filter((n) => n[0] === 'error')).toHaveLength(1)
    expect(sinks).toEqual(['spk', 'usb'])
  })

  it('apelido ainda velho na primeira enumeração: não perde a fixação', async () => {
    const { router, sinks, notices, mudar } = montar(lista('spk'))
    await router.attach()
    // spk sumiu, mas o apelido "Padrão" ainda aponta o aparelho que caiu
    await mudar([dev('default', 'Padrão - Alto-falantes (Realtek)', 'g1'), dev('usb', 'Microfone USB', 'g2')])
    expect(sinks).toEqual(['spk', ''])
    expect(router.snapshot.activeDeviceId).toBe('')
    await mudar(semSpk())
    expect(sinks).toEqual(['spk', '', 'usb'])
    expect(router.snapshot.activeDeviceId).toBe('usb')
    expect(notices.filter((n) => n[0] === 'error')).toHaveLength(1)
    await mudar(lista('spk'))
    expect(router.snapshot.activeDeviceId).toBe('spk')
  })

  it('falha do dispositivo com Padrão fixado: cai no padrão e volta depois', async () => {
    const { router, sinks, mudar } = montar(lista('spk'))
    await router.attach()
    router.fallbackToDefault()
    await new Promise((r) => setTimeout(r, 0))
    expect(sinks).toEqual(['spk', ''])
    expect(router.snapshot).toMatchObject({ activeDeviceId: '', missing: true })
    await mudar(lista('spk'))
    expect(sinks).toEqual(['spk', '', 'spk'])
    expect(router.snapshot).toMatchObject({ activeDeviceId: 'spk', missing: false })
  })

  it('select("") e logo select("X"): termina em X', async () => {
    const { router, sinks } = montar(lista('spk'))
    const a = router.select('')
    const b = router.select('usb')
    await Promise.all([a, b])
    expect(sinks.at(-1)).toBe('usb')
    expect(router.snapshot.activeDeviceId).toBe('usb')
  })

  it('o aviso da troca não repete se uma enumeração sem resolução vem no meio', async () => {
    const { router, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(lista('usb'))
    await mudar([dev('default', 'Padrão - Microfone USB', ''), dev('spk', 'Alto-falantes (Realtek)', 'g1'), dev('usb', 'Microfone USB', 'g2')]) // apelido sem groupId: não resolve
    await mudar(lista('usb'))
    expect(notices.filter((n) => n[0] === 'warning')).toHaveLength(1)
  })

  it('error depois do devicechange do mesmo desligamento: o fixado original continua guardado', async () => {
    const { router, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(semSpk())
    router.fallbackToDefault()
    await new Promise((r) => setTimeout(r, 0))
    await mudar(lista('spk'))
    expect(router.snapshot).toMatchObject({ activeDeviceId: 'spk', missing: false })
    expect(notices.filter((n) => n[1] === 'Alto-falantes (Realtek) voltou.')).toHaveLength(1)
  })

  it('error durante o apply("") da ativação não tira a fixação', async () => {
    const { router, sinks } = montar(lista('spk'))
    const p = router.attach()
    router.fallbackToDefault()
    await p
    expect(sinks).toEqual(['spk'])
    expect(router.snapshot.activeDeviceId).toBe('spk')
  })

  it('error com saída escolhida: grava activeDeviceId vazio mesmo com apply em curso', async () => {
    const { router, sinks } = montar(lista('spk'))
    await router.attach()
    const p = router.select('usb')
    router.fallbackToDefault()
    await p
    expect(sinks).toEqual(['spk', 'usb', ''])
    expect(router.snapshot.activeDeviceId).toBe('')
  })

  it('devicechange durante o select("") não usa o fixado velho', async () => {
    const { router, sinks, notices, definir, emitir } = montar(lista('spk'))
    await router.attach()
    const p = router.select('')
    definir(semSpk())
    emitir()
    await p
    await new Promise((r) => setTimeout(r, 0))
    expect(notices.filter((n) => n[0] === 'error')).toEqual([])
    expect(sinks.at(-1)).toBe('usb')
    expect(router.snapshot).toMatchObject({ activeDeviceId: 'usb', missing: false })
  })

  it('error durante a volta ao fixado não cancela a volta', async () => {
    const { router, sinks, notices, mudar, adiar } = montar(lista('spk'))
    await router.attach()
    await mudar(semSpk())
    const soltar = adiar('spk')
    const voltando = mudar(lista('spk'))
    await new Promise((r) => setTimeout(r, 0))
    router.fallbackToDefault()
    soltar()
    await voltando
    await new Promise((r) => setTimeout(r, 0))
    expect(sinks).toEqual(['spk', 'usb', 'spk'])
    expect(router.snapshot).toMatchObject({ activeDeviceId: 'spk', missing: false })
    expect(notices.filter((n) => n[1] === 'Alto-falantes (Realtek) voltou.')).toHaveLength(1)
    expect(notices.filter((n) => n[0] === 'error')).toHaveLength(1)
  })

  it('duas voltas ao fixado sobrepostas e um error entre elas: termina no fixado', async () => {
    const { router, sinks, segurar, presos, definir, emitir, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(semSpk())
    segurar('spk')
    definir(lista('spk'))
    emitir()
    emitir() // placa USB com entrada e saída: dois devicechange na volta
    await new Promise((r) => setTimeout(r, 0))
    expect(presos).toHaveLength(2)
    presos[0]() // a 1ª volta termina e é descartada (a 2ª é a mais nova)
    await new Promise((r) => setTimeout(r, 0))
    router.fallbackToDefault() // error do contexto com a 2ª volta ainda em curso
    presos[1]()
    await new Promise((r) => setTimeout(r, 0))
    expect(sinks).toEqual(['spk', 'usb', 'spk', 'spk'])
    expect(router.snapshot).toMatchObject({ activeDeviceId: 'spk', missing: false })
  })

  it('error com o fixado já perdido e na padrão do sistema não reaplica nada', async () => {
    const { router, sinks, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar([dev('default', 'Padrão - Alto-falantes (Realtek)', 'g1'), dev('usb', 'Microfone USB', 'g2')])
    expect(router.snapshot.activeDeviceId).toBe('')
    router.fallbackToDefault()
    await new Promise((r) => setTimeout(r, 0))
    expect(sinks).toEqual(['spk', ''])
  })
})

describe('OutputRouter: avisos pelo nome do aparelho', () => {
  beforeEach(() => vi.useRealTimers())
  afterEach(() => vi.unstubAllGlobals())

  const semSpk = (): Dev[] => [dev('default', 'Padrão - Microfone USB', 'g2'), dev('usb', 'Microfone USB', 'g2')]

  it('saída escolhida que não abre: nome da lista, sem o texto técnico do erro', async () => {
    const { router, notices, falhar } = montar(lista('spk'))
    falhar('usb')
    await router.select('usb')
    await router.attach()
    expect(notices[0]).toEqual(['error', 'Microfone USB não está ligado. Tocando na saída padrão do Windows.'])
  })

  it('aparelho fora da lista: usa o último nome salvo para o id', async () => {
    const { router, notices, falhar } = montar(lista('spk'))
    falhar('palco')
    await router.select('palco', 'Caixa do palco')
    await router.attach()
    expect(notices[0]).toEqual(['error', 'Caixa do palco não está ligado. Tocando na saída padrão do Windows.'])
  })

  it('sem nome conhecido (escolha antiga sem nome salvo): texto sem nome', async () => {
    const { router, notices, falhar } = montar(lista('spk'))
    falhar('palco')
    await router.select('palco')
    await router.attach()
    expect(notices[0]).toEqual(['error', 'A saída escolhida não está ligada. Tocando na saída padrão do Windows.'])
  })

  it('sem os nomes do sistema, o apelido "Saída N" não vira nome', async () => {
    const { router, notices, falhar } = montar(lista('spk', false))
    falhar('usb')
    await router.select('usb')
    await router.attach()
    expect([...new Set(notices.map((n) => n[1]))]).toEqual(['A saída escolhida não está ligada. Tocando na saída padrão do Windows.'])
  })

  it('knownLabel: nome da lista; vazio se o id é desconhecido', async () => {
    const { router } = montar(lista('spk'))
    await router.refresh()
    expect(router.knownLabel('usb')).toBe('Microfone USB')
    expect(router.knownLabel('nada')).toBe('')
  })

  it('escolhida desligada no meio e reconectada: avisa com o nome', async () => {
    const { router, notices, mudar } = montar(lista('spk'))
    await router.select('usb')
    await router.attach()
    await mudar(semSpk().filter((d) => d.deviceId !== 'usb'))
    await mudar(lista('spk'))
    expect(notices).toEqual([
      ['error', 'Microfone USB foi desligado. Tocando na saída padrão do Windows.'],
      ['warning', 'Microfone USB voltou.'],
    ])
  })

  it('escolhida desligada no meio, sem nome conhecido: texto sem nome', async () => {
    const { router, notices, mudar } = montar(lista('spk'))
    await router.select('palco')
    await router.attach()
    await mudar(lista('usb'))
    expect(notices[0]).toEqual(['error', 'A saída escolhida foi desligada. Tocando na saída padrão do Windows.'])
  })

  it('padrão do sistema fixada num aparelho que cai: nome do aparelho fixado, e ao voltar', async () => {
    const { router, notices, mudar } = montar(lista('spk'))
    await router.attach()
    await mudar(semSpk())
    await mudar(lista('spk'))
    expect(notices).toEqual([
      ['error', 'Alto-falantes (Realtek) foi desligado. Tocando na saída padrão do Windows.'],
      ['warning', 'Alto-falantes (Realtek) voltou.'],
    ])
  })
})
