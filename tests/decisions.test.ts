import { describe, expect, it } from 'vitest'
import {
  autoEndFade,
  buildPreviewCue,
  createTriggerGuard,
  crossfadeLoopTail,
  followCrossfade,
  isPreviewId,
  loopCrossfadeFor,
  padPreviewCue,
  padTriggerAction,
  planTransition,
  playRegion,
  previewOptionId,
  previewRoute,
  previewSharesEventOutput,
  previewSinkId,
  regionProgress,
  resolveOutputId,
  sanitizePreviewDevice,
  sanitizePreviewVolume,
} from '../src/audio/decisions'
import type { OutputDevice } from '../src/audio/types'
import { createCue, createPad } from '../src/domain/defaults'

describe('previewRoute (para onde vai a prévia do editor)', () => {
  it('sem fone escolhido: mesmas caixas do evento, como sempre', () => {
    expect(previewRoute('', true, false)).toBe('main')
    expect(previewRoute('', false, true)).toBe('main')
  })

  it('com fone presente e navegador capaz: só no fone', () => {
    expect(previewRoute('fone-usb', true, false)).toBe('phones')
    expect(previewRoute('default', true, false)).toBe('phones')
  })

  it('fone ausente ou navegador sem escolha de saída: indisponível — nunca volta para as caixas', () => {
    expect(previewRoute('fone-usb', true, true)).toBe('unavailable')
    expect(previewRoute('fone-usb', false, false)).toBe('unavailable')
  })
})

describe('ids do fone da prévia', () => {
  it("'' do seletor = mesmas caixas; a saída padrão do sistema vira 'default' e volta a '' no setSinkId", () => {
    expect(previewOptionId('')).toBe('default')
    expect(previewOptionId('usb-1')).toBe('usb-1')
    expect(previewSinkId('default')).toBe('')
    expect(previewSinkId('usb-1')).toBe('usb-1')
  })

  it('avisa quando o fone é a mesma saída do evento (o público ouviria)', () => {
    expect(previewSharesEventOutput('default', '')).toBe(true)
    expect(previewSharesEventOutput('usb-1', 'usb-1')).toBe(true)
    expect(previewSharesEventOutput('usb-1', '')).toBe(false)
    expect(previewSharesEventOutput('', '')).toBe(false)
  })
})

describe('fone da prévia = saída do evento, pelo aparelho de verdade', () => {
  // Como o Chrome lista no Windows: o apelido "Padrão - X" (a lista guarda como ''), o de
  // comunicação e o próprio X, todos com o groupId de X.
  const notebook: OutputDevice[] = [
    { deviceId: '', label: 'Padrão - Alto-falantes (Realtek(R) Audio)', groupId: 'g-realtek' },
    { deviceId: 'communications', label: 'Comunicações - Alto-falantes (Realtek(R) Audio)', groupId: 'g-realtek' },
    { deviceId: 'id-realtek', label: 'Alto-falantes (Realtek(R) Audio)', groupId: 'g-realtek' },
    { deviceId: 'id-hdmi', label: 'Realtek Digital Output (Realtek(R) Audio)', groupId: 'g-realtek' },
    { deviceId: 'id-fone', label: 'Fone de ouvido (USB Headset)', groupId: 'g-fone' },
  ]

  it("o apelido vira o aparelho real: '', 'default' e 'communications'", () => {
    expect(resolveOutputId('', notebook)).toBe('id-realtek')
    expect(resolveOutputId('default', notebook)).toBe('id-realtek')
    expect(resolveOutputId('communications', notebook)).toBe('id-realtek')
    expect(resolveOutputId('id-fone', notebook)).toBe('id-fone')
  })

  it("'default' no fone com X escolhido no evento (e o contrário): mesma saída, o público ouviria", () => {
    expect(previewSharesEventOutput('default', 'id-realtek', notebook)).toBe(true)
    expect(previewSharesEventOutput('id-realtek', '', notebook)).toBe(true)
    expect(previewSharesEventOutput('communications', '', notebook)).toBe(true)
    expect(previewSharesEventOutput('communications', 'id-realtek', notebook)).toBe(true)
  })

  it('aparelhos diferentes continuam diferentes', () => {
    expect(previewSharesEventOutput('id-fone', '', notebook)).toBe(false)
    expect(previewSharesEventOutput('default', 'id-fone', notebook)).toBe(false)
    // Mesmo groupId, nome que não está no do apelido: outra saída do mesmo chip.
    expect(previewSharesEventOutput('id-hdmi', '', notebook)).toBe(false)
  })

  it('interface USB com duas saídas e o mesmo groupId: Line 3-4 no fone e Line 1-2 nas caixas não dão alarme', () => {
    const usb: OutputDevice[] = [
      { deviceId: '', label: 'Padrão - Line 1-2 (Focusrite USB Audio)', groupId: 'g-usb' },
      { deviceId: 'id-l12', label: 'Line 1-2 (Focusrite USB Audio)', groupId: 'g-usb' },
      { deviceId: 'id-l34', label: 'Line 3-4 (Focusrite USB Audio)', groupId: 'g-usb' },
    ]
    expect(previewSharesEventOutput('id-l34', 'id-l12', usb)).toBe(false)
    expect(previewSharesEventOutput('id-l34', '', usb)).toBe(false)
    expect(previewSharesEventOutput('default', 'id-l34', usb)).toBe(false)
    // A mesma saída, por apelido ou pelo id, continua dando alarme.
    expect(previewSharesEventOutput('default', 'id-l12', usb)).toBe(true)
    expect(previewSharesEventOutput('id-l12', '', usb)).toBe(true)
  })

  it('sem dados para resolver (nomes escondidos, sem groupId, empate), compara como antes', () => {
    const hidden: OutputDevice[] = [
      { deviceId: '', label: 'Padrão do sistema', groupId: '' },
      { deviceId: 'id-realtek', label: 'Saída 2', groupId: '' },
    ]
    expect(resolveOutputId('', hidden)).toBe('default')
    expect(previewSharesEventOutput('id-realtek', '', hidden)).toBe(false)
    expect(previewSharesEventOutput('default', '', hidden)).toBe(true)
    expect(previewSharesEventOutput('communications', 'communications', hidden)).toBe(true)
    // Dois aparelhos com o mesmo nome dentro do apelido: não dá para saber qual é.
    const twins: OutputDevice[] = [
      { deviceId: '', label: 'Padrão - Alto-falantes (USB)', groupId: 'g' },
      { deviceId: 'id-a', label: 'Alto-falantes (USB)', groupId: 'g' },
      { deviceId: 'id-b', label: 'Alto-falantes (USB)', groupId: 'g' },
    ]
    expect(resolveOutputId('', twins)).toBe('default')
    expect(previewSharesEventOutput('id-a', '', twins)).toBe(false)
  })
})

describe('preferências do fone vindas do banco', () => {
  it('fone: texto curto vale; dado antigo ou estranho = mesmas caixas', () => {
    expect(sanitizePreviewDevice('usb-1')).toBe('usb-1')
    expect(sanitizePreviewDevice(undefined)).toBe('')
    expect(sanitizePreviewDevice(42)).toBe('')
    expect(sanitizePreviewDevice({ id: 'x' })).toBe('')
    expect(sanitizePreviewDevice('x'.repeat(300))).toBe('')
  })

  it('volume: 0–1; ausente ou inválido = 100%', () => {
    expect(sanitizePreviewVolume(0.4)).toBe(0.4)
    expect(sanitizePreviewVolume(0)).toBe(0)
    expect(sanitizePreviewVolume(3)).toBe(1)
    expect(sanitizePreviewVolume(-1)).toBe(0)
    expect(sanitizePreviewVolume(undefined)).toBe(1)
    expect(sanitizePreviewVolume('0.5')).toBe(1)
    expect(sanitizePreviewVolume(Number.NaN)).toBe(1)
  })
})

describe('buildPreviewCue (prévia do editor)', () => {
  const cue = createCue({ id: 'c1', name: 'Hino', loop: true, transition: 'crossfade', trimIn: 10, trimOut: 60 })

  it('início: N segundos a partir do Trim In, sem loop nem transição', () => {
    const preview = buildPreviewCue(cue, 'start', 6, 100)
    expect(preview).toMatchObject({ trimIn: 10, trimOut: 16, loop: false, transition: 'overlap', name: 'Prévia: Hino' })
    expect(isPreviewId(preview.id)).toBe(true)
    expect(isPreviewId(cue.id)).toBe(false)
  })

  it('final: os últimos N segundos até o Trim Out (ou até o fim do arquivo)', () => {
    expect(buildPreviewCue(cue, 'end', 6, 100)).toMatchObject({ trimIn: 54, trimOut: 60 })
    expect(buildPreviewCue({ ...cue, trimOut: null }, 'end', 6, 100)).toMatchObject({ trimIn: 94, trimOut: 100 })
  })

  it('a prévia nunca emenda na próxima faixa', () => {
    expect(buildPreviewCue({ ...cue, autoFollow: true }, 'end', 6, 100).autoFollow).toBe(false)
  })

  it('trecho mais curto que a prévia: toca o trecho inteiro', () => {
    const short = { ...cue, trimIn: 10, trimOut: 12 }
    expect(buildPreviewCue(short, 'start', 6, 100)).toMatchObject({ trimIn: 10, trimOut: 12 })
    expect(buildPreviewCue(short, 'end', 6, 100)).toMatchObject({ trimIn: 10, trimOut: 12 })
  })
})

describe('buildPreviewCue a partir de um ponto (clique na forma de onda)', () => {
  const cue = createCue({ id: 'c1', name: 'Hino', loop: true, transition: 'crossfade', trimIn: 10, trimOut: 60 })

  it('N segundos a partir do ponto, ignorando o trecho (antes do Começo e depois do Fim também)', () => {
    expect(buildPreviewCue(cue, 30, 6, 100)).toMatchObject({ id: 'preview:c1', trimIn: 30, trimOut: 36, loop: false, transition: 'overlap' })
    expect(buildPreviewCue(cue, 5, 6, 100)).toMatchObject({ trimIn: 5, trimOut: 11 })
    expect(buildPreviewCue(cue, 70, 6, 100)).toMatchObject({ trimIn: 70, trimOut: 76 })
  })

  it('perto do fim toca o que sobra; no fim, o último décimo (nunca volta ao começo do arquivo)', () => {
    expect(buildPreviewCue(cue, 97, 6, 100)).toMatchObject({ trimIn: 97, trimOut: 100 })
    const atEnd = buildPreviewCue(cue, 100, 6, 100)
    expect(atEnd.trimIn).toBeCloseTo(99.9, 9)
    expect(atEnd.trimOut).toBe(100)
    expect(playRegion(100, atEnd.trimIn, atEnd.trimOut).start).toBeCloseTo(99.9, 9)
  })

  it('ponto inválido vira o começo do arquivo; duração desconhecida toca N segundos', () => {
    expect(buildPreviewCue(cue, -3, 6, 100)).toMatchObject({ trimIn: 0, trimOut: 6 })
    expect(buildPreviewCue(cue, Number.NaN, 6, 100)).toMatchObject({ trimIn: 0, trimOut: 6 })
    expect(buildPreviewCue(cue, 30, 6, 0)).toMatchObject({ trimIn: 30, trimOut: 36 })
  })
})

describe('padPreviewCue (prévia no editor de efeito)', () => {
  it('cue temporária com o áudio, o corte e o volume do efeito; a prévia fica com o id preview:<efeito>', () => {
    const pad = createPad('A', 2, { id: 'p1', name: 'Sino', assetId: 'som', trimIn: 0.5, trimOut: 2.5, volume: 0.8, loop: true, mode: 'toggle' })
    expect(buildPreviewCue(padPreviewCue(pad), 'start', 6, 3)).toMatchObject({
      id: 'preview:p1',
      name: 'Prévia: Sino',
      assetId: 'som',
      trimIn: 0.5,
      trimOut: 2.5,
      volume: 0.8,
      loop: false,
      autoFollow: false,
    })
    expect(buildPreviewCue(padPreviewCue(pad), 'end', 1, 3)).toMatchObject({ trimIn: 1.5, trimOut: 2.5 })
    expect(buildPreviewCue(padPreviewCue(pad), 0.2, 6, 3)).toMatchObject({ trimIn: 0.2, trimOut: 3 })
  })
})

describe('followCrossfade (emendar na próxima)', () => {
  it('a próxima entra quando falta o tempo pedido; a transição dura o que ainda falta', () => {
    expect(followCrossfade(6, 60, 10)).toBeNull()
    expect(followCrossfade(6, 60, 6)).toBe(6)
    expect(followCrossfade(6, 60, 2.5)).toBe(2.5)
  })

  it('limitada à metade da faixa; desligada ou fim desconhecido não emenda', () => {
    expect(followCrossfade(6, 8, 5)).toBeNull()
    expect(followCrossfade(6, 8, 4)).toBe(4)
    expect(followCrossfade(0, 60, 1)).toBeNull()
    expect(followCrossfade(6, Number.POSITIVE_INFINITY, 1)).toBeNull()
  })
})

describe('padTriggerAction', () => {
  it('overlap sempre dispara uma voz nova (polifonia real)', () => {
    expect(padTriggerAction('overlap', 0)).toBe('start')
    expect(padTriggerAction('overlap', 5)).toBe('start')
  })

  it('retrigger recomeça do zero se já estiver tocando', () => {
    expect(padTriggerAction('retrigger', 0)).toBe('start')
    expect(padTriggerAction('retrigger', 2)).toBe('restart')
  })

  it('toggle liga e desliga', () => {
    expect(padTriggerAction('toggle', 0)).toBe('start')
    expect(padTriggerAction('toggle', 1)).toBe('stop')
  })
})

describe('planTransition', () => {
  const base = { fadeIn: 1.5, crossfadeDuration: 4 }

  it('sobrepor não mexe nas outras cues', () => {
    expect(planTransition({ ...base, transition: 'overlap' })).toEqual({ fadeIn: 1.5, others: { kind: 'none' } })
  })

  it('fade out anterior: cada cue sai com o próprio fade-out padrão', () => {
    expect(planTransition({ ...base, transition: 'fadeOutOthers' })).toEqual({
      fadeIn: 1.5,
      others: { kind: 'ownFadeOut' },
    })
  })

  it('crossfade: mesma duração na entrada e na saída', () => {
    expect(planTransition({ ...base, transition: 'crossfade' })).toEqual({
      fadeIn: 4,
      others: { kind: 'fixed', duration: 4 },
    })
  })
})

describe('playRegion', () => {
  it('sem trim = arquivo inteiro', () => {
    expect(playRegion(100, 0, null)).toEqual({ start: 0, end: 100, length: 100 })
  })

  it('respeita Trim In / Trim Out', () => {
    expect(playRegion(100, 10, 50)).toEqual({ start: 10, end: 50, length: 40 })
  })

  it('ignora Trim Out antes do Trim In', () => {
    expect(playRegion(100, 10, 5)).toEqual({ start: 10, end: 100, length: 90 })
  })

  it('Trim Out além do arquivo é limitado à duração', () => {
    expect(playRegion(100, 0, 500).end).toBe(100)
  })

  it('Trim In além do fim volta para o início', () => {
    expect(playRegion(100, 150, null).start).toBe(0)
  })

  it('duração desconhecida: fim = Trim Out ou infinito', () => {
    expect(playRegion(0, 5, 30)).toEqual({ start: 5, end: 30, length: 25 })
    expect(playRegion(Number.NaN, 5, null).end).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('regionProgress (progresso do efeito dentro do trecho)', () => {
  it('relativo ao trecho: metade do trecho = 0,5; sem repetir, para em 1', () => {
    expect(regionProgress(1.25, 2.5, false)).toBe(0.5)
    expect(regionProgress(9, 2.5, false)).toBe(1)
    expect(regionProgress(-0.01, 2.5, false)).toBe(0)
  })

  it('repetindo, volta a 0 a cada volta do trecho', () => {
    expect(regionProgress(3, 2, true)).toBe(0.5)
    expect(regionProgress(4, 2, true)).toBe(0)
  })

  it('repetindo com emenda: a primeira volta é o trecho inteiro; as seguintes recomeçam depois da emenda', () => {
    expect(regionProgress(1, 2, true, 0.5)).toBe(0.5)
    expect(regionProgress(2, 2, true, 0.5)).toBe(0.25) // segunda volta: começa em 0,5 s
    expect(regionProgress(2.75, 2, true, 0.5)).toBe(0.625)
    expect(regionProgress(3.5, 2, true, 0.5)).toBe(0.25) // cada volta dura 1,5 s
    expect(regionProgress(3, 2, true, 5)).toBe(0.5) // emenda inválida = sem emenda
  })

  it('trecho inválido = 0', () => {
    expect(regionProgress(1, 0, false)).toBe(0)
    expect(regionProgress(1, Number.POSITIVE_INFINITY, true)).toBe(0)
    expect(regionProgress(Number.NaN, 2, false)).toBe(0)
  })
})

describe('crossfadeLoopTail (emenda cruzada da repetição de um efeito)', () => {
  const rate = 1000
  const n = 1000
  /** 1 s de uma onda de 7,3 Hz: o fim não casa com o começo (repetir direto estala). */
  const wave = (): Float32Array => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 7.3 * i) / rate))
  const steps = (samples: Float32Array): number[] => Array.from(samples.slice(1), (v, i) => Math.abs(v - samples[i]))

  it('a volta não salta: da última amostra para a da emenda, o passo é o da própria onda', () => {
    const original = wave()
    const natural = Math.max(...steps(original))
    expect(Math.abs(original[0] - original[n - 1])).toBeGreaterThan(10 * natural) // repetir direto salta

    const m = 250
    const loop = wave()
    crossfadeLoopTail(loop, m)
    // Tocado: 0…n−1, depois m…n−1, m…n−1…
    expect(Math.abs(loop[m] - loop[n - 1])).toBeLessThanOrEqual(natural * 1.0001)
    expect(Math.max(...steps(loop))).toBeLessThan(2 * natural)
  })

  it('só mexe na emenda: o começo e o meio do trecho ficam intactos; emenda maior que a metade é limitada', () => {
    const original = wave()
    const loop = wave()
    crossfadeLoopTail(loop, 250)
    expect(loop.slice(0, n - 250)).toEqual(original.slice(0, n - 250))

    const short = Float32Array.from({ length: 10 }, (_, i) => i)
    crossfadeLoopTail(short, 50)
    expect(Array.from(short.slice(0, 5))).toEqual([0, 1, 2, 3, 4])
    expect(short[9]).toBeCloseTo(4, 6)
  })

  /** A lei de antes, de potência constante (cos/sen), para comparar. */
  function powerLaw(samples: Float32Array, m: number): Float32Array {
    const out = Float32Array.from(samples)
    for (let i = 0; i < m; i++) {
      const x = ((i + 1) / m) * (Math.PI / 2)
      out[samples.length - m + i] = samples[samples.length - m + i] * Math.cos(x) + samples[i] * Math.sin(x)
    }
    return out
  }

  it('material sem correlação continua com a lei de potência constante (cos/sen); correlação negativa conta como 0', () => {
    const m = 200
    // Começo +−+− e fim ++−−: a soma dos produtos é exatamente 0.
    const orthogonal = Float32Array.from({ length: n }, (_, i) => {
      if (i < m) return i % 2 === 0 ? 0.5 : -0.5
      if (i >= n - m) return (i - (n - m)) % 4 < 2 ? 0.5 : -0.5
      return 0.25
    })
    const expected = powerLaw(orthogonal, m)
    crossfadeLoopTail(orthogonal, m)
    expect(orthogonal).toEqual(expected)

    // Fim em oposição de fase ao começo (ρ = −1): conta como 0, a mesma lei.
    const opposite = wave()
    for (let i = 0; i < m; i++) opposite[n - m + i] = -opposite[i]
    const same = powerLaw(opposite, m)
    crossfadeLoopTail(opposite, m)
    expect(opposite).toEqual(same)
  })

  it('em fase (ρ = 1) a emenda é a soma linear: o nível não sobe (com cos/sen, o meio subiria +3 dB)', () => {
    const m = 200
    const steady = new Float32Array(n).fill(0.5)
    crossfadeLoopTail(steady, m)
    for (const value of steady) expect(value).toBeCloseTo(0.5, 6)
    // O meio da emenda (θ = 45°) na lei de antes.
    expect(powerLaw(new Float32Array(n).fill(0.5), m)[n - m + 99]).toBeCloseTo(0.5 * Math.SQRT2, 6)
  })
})

describe('loopCrossfadeFor', () => {
  it('limita a 1/4 da região', () => {
    expect(loopCrossfadeFor(40, 1)).toBe(1)
    expect(loopCrossfadeFor(2, 1)).toBe(0.5)
  })

  it('região inválida ou pedido inválido → 0', () => {
    expect(loopCrossfadeFor(Number.POSITIVE_INFINITY, 1)).toBe(0)
    expect(loopCrossfadeFor(0, 1)).toBe(0)
    expect(loopCrossfadeFor(10, -1)).toBe(0)
  })
})

describe('autoEndFade', () => {
  it('sem Trim Out o arquivo termina natural (sem fade)', () => {
    expect(autoEndFade(playRegion(100, 0, null), null, 100, 2)).toBe(0)
  })

  it('Trim Out no fim real do arquivo também não precisa de fade', () => {
    expect(autoEndFade(playRegion(100, 0, 99.98), 99.98, 100, 2)).toBe(0)
  })

  it('Trim Out antes do fim usa o fade-out da cue, até metade da região', () => {
    expect(autoEndFade(playRegion(100, 10, 50), 50, 100, 2)).toBe(2)
    expect(autoEndFade(playRegion(100, 10, 14), 14, 100, 8)).toBe(2)
  })
})

describe('createTriggerGuard (anti-clique-duplo)', () => {
  it('bloqueia a mesma cue por 400 ms e libera depois', () => {
    let now = 0
    const allow = createTriggerGuard(400, () => now)
    expect(allow('cue-1')).toBe(true)
    now = 100
    expect(allow('cue-1')).toBe(false)
    now = 399
    expect(allow('cue-1')).toBe(false)
    now = 400
    expect(allow('cue-1')).toBe(true)
  })

  it('cues diferentes são independentes', () => {
    let now = 0
    const allow = createTriggerGuard(400, () => now)
    expect(allow('a')).toBe(true)
    now = 10
    expect(allow('b')).toBe(true)
    expect(allow('a')).toBe(false)
  })

  it('mark renova a janela sem perguntar: a mesma chave fica barrada por mais 400 ms a partir dele', () => {
    let now = 0
    const allow = createTriggerGuard(400, () => now)
    expect(allow('go')).toBe(true)
    now = 200
    expect(allow('go')).toBe(false)
    allow.mark('go')
    now = 500
    expect(allow('go')).toBe(false) // 300 ms depois do mark
    now = 600
    expect(allow('go')).toBe(true)
  })

  it('com muitas cues na sessão, a poda do mapa não solta quem ainda está na janela', () => {
    let now = 0
    const allow = createTriggerGuard(400, () => now)
    for (let i = 0; i < 100; i++) {
      now = i * 10
      expect(allow(`cue-${i}`)).toBe(true)
    }
    now = 1000
    expect(allow('cue-99')).toBe(false) // disparada em 990: ainda dentro dos 400 ms
    expect(allow('cue-0')).toBe(true) // disparada em 0: a janela já passou
  })
})
