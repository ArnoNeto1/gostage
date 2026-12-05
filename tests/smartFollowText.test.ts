import { describe, expect, it } from 'vitest'
import type { FollowKind } from '../src/audio/followPlan'
import type { PlanReason, PlanSummary } from '../src/audio/transition/planTransition'
import {
  BEATS_CREDIT,
  SMART_FOLLOW_DESCRIPTION,
  describePlan,
  describeRhythm,
  smartFollowBlock,
  type SmartFollowConditions,
} from '../src/audio/transition/smartFollowText'
import type { AssetRhythm } from '../src/domain/types'

const ok: SmartFollowConditions = { desktop: true, sharedBuffers: true, unavailable: null, tag: 'fundo' }

/** Batidas a cada 60/bpm s, com o primeiro tempo de cada compasso marcado (ou não). */
function analyzed(bpm: number, downbeatEvery: number | null, strength = 255): AssetRhythm {
  const period = 60 / bpm
  const beats = Float32Array.from({ length: 60 }, (_, i) => 1 + i * period)
  const downbeats = downbeatEvery === null ? new Float32Array(0) : Float32Array.from(beats.filter((_, i) => i % downbeatEvery === 0))
  return { status: 'analyzed', version: 1, beats, downbeats, strength: new Uint8Array(beats.length).fill(strength) }
}

describe('smartFollowBlock', () => {
  it('sem condição que impeça: null', () => {
    expect(smartFollowBlock(ok)).toBeNull()
  })

  it('só no app de Windows', () => {
    expect(smartFollowBlock({ ...ok, desktop: false })).toBe('Disponível no app de Windows')
  })

  it('WebView2 antigo, sem buffers compartilhados', () => {
    expect(smartFollowBlock({ ...ok, sharedBuffers: false })).toBe('Atualize o WebView2 Runtime para usar a troca inteligente')
  })

  it('o motivo da fila vem depois', () => {
    expect(smartFollowBlock({ ...ok, unavailable: 'Sem modelo' })).toBe('Sem modelo')
  })

  it('o hino toca sempre até o fim', () => {
    expect(smartFollowBlock({ ...ok, tag: 'hino' })).toBe('O hino toca sempre até o fim.')
  })

  it('a ordem: app, WebView2, fila, hino', () => {
    const all = { desktop: false, sharedBuffers: false, unavailable: 'x', tag: 'hino' } as const
    expect(smartFollowBlock(all)).toBe('Disponível no app de Windows')
    expect(smartFollowBlock({ ...all, desktop: true })).toBe('Atualize o WebView2 Runtime para usar a troca inteligente')
    expect(smartFollowBlock({ ...all, desktop: true, sharedBuffers: true })).toBe('x')
    expect(smartFollowBlock({ ...all, desktop: true, sharedBuffers: true, unavailable: null })).toBe('O hino toca sempre até o fim.')
  })
})

describe('describeRhythm', () => {
  it('sem ritmo ainda', () => {
    expect(describeRhythm(null, 200)).toBe('Esperando a análise das batidas (roda no modo edição, com tudo em silêncio).')
    expect(describeRhythm(undefined, 200)).toBe('Esperando a análise das batidas (roda no modo edição, com tudo em silêncio).')
  })

  it('pulada e falha', () => {
    expect(describeRhythm({ status: 'skipped', version: 1 }, 200)).toBe('Longa demais para a análise das batidas.')
    expect(describeRhythm({ status: 'failed', version: 1 }, 200)).toBe('Não deu para analisar as batidas desta música.')
  })

  it('analisada: batida firme, pulso e nada', () => {
    expect(describeRhythm(analyzed(124, 4), 60)).toBe('124 BPM, compasso de 4.')
    expect(describeRhythm(analyzed(124, null), 60)).toBe('124 BPM, compasso irregular.')
    expect(describeRhythm(analyzed(124, 4, 10), 60)).toBe('Sem batida clara.')
  })

  describe('por janelas de 30 s (passo de 15 s)', () => {
    /**
     * Batidas no andamento `bpmAt(t)` de 0,5 s até `to`, no quadro de 20 ms do modelo; tempo forte a cada 4.
     * Em `half` (s), o modelo marca só uma batida em cada duas (e mede a metade do andamento).
     */
    function tempoTrack(bpmAt: (t: number) => number, to: number, half: [number, number] = [0, 0]): AssetRhythm {
      const beats: number[] = []
      const downbeats: number[] = []
      for (let t = 0.5, k = 0; t <= to; t += 60 / bpmAt(t), k++) {
        if (k % 2 === 1 && t >= half[0] && t < half[1]) continue
        const marked = Math.round(t / 0.02) * 0.02
        beats.push(marked)
        if (k % 4 === 0) downbeats.push(marked)
      }
      return { status: 'analyzed', version: 1, beats: Float32Array.from(beats), downbeats: Float32Array.from(downbeats), strength: new Uint8Array(beats.length).fill(255) }
    }

    it('andamento que oscila 0,4% (a música inteira não cabe numa reta só): o BPM das janelas', () => {
      const wobble = tempoTrack((t) => 186 * (1 + 0.004 * Math.sin((2 * Math.PI * t) / 120)), 179.5)
      expect(describeRhythm(wobble, 180)).toBe('186 BPM, compasso de 4.')
    })

    it('andamento que vai de 100 a 110 BPM: a faixa dos BPM das janelas', () => {
      expect(describeRhythm(tempoTrack((t) => 100 + (10 * t) / 180, 179.5), 180)).toBe('101–109 BPM, compasso de 4.')
    })

    it('janelas a 70 e a 140 BPM (o modelo marca uma batida em cada duas): o BPM na oitava da mediana', () => {
      // 140 BPM; de 90 s em diante, só as batidas pares: 6 janelas a 140 e 5 a 70.
      expect(describeRhythm(tempoTrack(() => 140, 179.5, [90, 180]), 180)).toBe('140 BPM, compasso de 4.')
    })

    it('a oitava dobrada não esconde o andamento que varia de verdade: de 150 a 155 BPM, a faixa', () => {
      // De 149,5 a 155,9 BPM em 180 s; de 60 a 120 s, só as batidas pares (as janelas dali medem ~76).
      expect(describeRhythm(tempoTrack((t) => 149.5 + (6.4 * t) / 180, 179.5, [60, 120]), 180)).toBe('150–155 BPM, compasso de 4.')
    })

    it('batida firme em ao menos metade das janelas; em menos, o pulso, com compasso irregular', () => {
      // Batida só de 0,5 a 31 s: firme em [0, 30] e [15, 45].
      const intro = tempoTrack(() => 120, 31)
      expect(describeRhythm(intro, 75)).toBe('120 BPM, compasso de 4.')
      expect(describeRhythm(intro, 90)).toBe('120 BPM, compasso irregular.')
    })

    it('faixa com menos de 30 s: uma janela só, a faixa toda', () => {
      expect(describeRhythm(tempoTrack(() => 124, 19.5), 20)).toBe('124 BPM, compasso de 4.')
    })

    it('guarda a descrição por análise: a mesma análise, com a mesma duração, não é medida de novo', () => {
      // O editor descreve a faixa a cada render. Uma análise não muda depois de pronta (a nova é outro
      // objeto); enfraquecer as batidas aqui só mostra que a segunda chamada não refez a conta.
      const rhythm = tempoTrack(() => 124, 59.5)
      expect(describeRhythm(rhythm, 60)).toBe('124 BPM, compasso de 4.')
      if (rhythm.status === 'analyzed') rhythm.strength.fill(10)
      expect(describeRhythm(rhythm, 60)).toBe('124 BPM, compasso de 4.')
      expect(describeRhythm(rhythm, 61)).toBe('Sem batida clara.')
    })
  })

  it('o crédito do modelo', () => {
    expect(BEATS_CREDIT).toBe('Batidas por IA no próprio computador, sem internet: modelo Beat This!, da Universidade Johannes Kepler de Linz, licença MIT.')
  })

  it('a descrição da opção (editor da faixa e Sequência): a atual quase até o fim, a próxima do começo', () => {
    expect(SMART_FOLLOW_DESCRIPTION).toBe('A que está tocando vai quase até o fim e a próxima entra do começo dela; quando dá, em cima da batida.')
  })
})

describe('describePlan', () => {
  /** Resumo com BPM e segundos quebrados: o texto arredonda (124,3 → 124; 121,8 → 122; 9,2 → 9). */
  const planned = (kind: FollowKind, reason: PlanReason, extra: Partial<PlanSummary> = {}): PlanSummary => ({
    kind,
    reason,
    bpmA: 124.3,
    bpmB: 121.8,
    secondsBeforeEnd: 9.2,
    rate: 1,
    ...extra,
  })
  const plain = (reason: PlanReason): PlanSummary => ({ kind: 'plain', reason, bpmA: null, bpmB: null, secondsBeforeEnd: null, rate: 1 })
  const cases: [PlanSummary, string][] = [
    [planned('beat', 'match'), 'Na batida: 124 → 122 BPM, começa ~9 s antes do fim.'],
    [
      planned('beat', 'match', { bpmA: 133.2, bpmB: 139.8, rate: 133.2 / 139.8 }),
      'Na batida: 133 → 140 BPM (a próxima acompanha o andamento durante a troca), começa ~9 s antes do fim.',
    ],
    [planned('cut', 'meter'), 'Corte na batida (compassos diferentes), começa ~9 s antes do fim.'],
    [planned('cut', 'tempo', { bpmB: 95.6 }), 'Corte na batida (andamentos diferentes: 124 e 96 BPM), começa ~9 s antes do fim.'],
    [planned('cut', 'drift'), 'Corte na batida (a emenda é curta demais para entrar na batida), começa ~9 s antes do fim.'],
    [planned('phrase', 'no-beat-a'), 'Suave na frase: esta música não tem batida clara, começa ~9 s antes do fim.'],
    [planned('phrase', 'no-beat-b'), 'Suave na frase: a próxima não tem batida clara, começa ~9 s antes do fim.'],
    [planned('phrase', 'no-beat-both'), 'Suave na frase: nenhuma das duas tem batida clara, começa ~9 s antes do fim.'],
    [planned('phrase', 'unaligned', { secondsBeforeEnd: 23.5 }), 'Suave na frase, começa ~24 s antes do fim.'],
    [plain('pending-a'), 'Emenda comum até terminar a análise das batidas desta música.'],
    [plain('pending-b'), 'Emenda comum até terminar a análise das batidas da próxima.'],
    [plain('failed-a'), 'Emenda comum: não deu para analisar as batidas desta música.'],
    [plain('failed-b'), 'Emenda comum: não deu para analisar as batidas da próxima.'],
    [plain('hymn'), 'O hino toca sempre até o fim: emenda comum.'],
    [plain('hymn-next'), 'A próxima é o hino: emenda comum, e ele começa do início.'],
    [plain('short'), 'Emenda comum: faixa curta demais para escolher o momento.'],
  ]
  for (const [summary, text] of cases) {
    it(`${summary.reason}: ${text}`, () => {
      expect(describePlan(summary)).toBe(text)
    })
  }
})
