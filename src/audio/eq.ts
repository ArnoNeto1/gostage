import type { EqBand, EqBands } from '../domain/types'
import { sanitizeEq } from '../domain/validation'
import { FADER_RAMP } from './constants'
import { primeParam, rampParam } from './ramp'

/**
 * As três faixas do equalizador, na ordem do sinal: graves numa prateleira baixa (100 Hz), médios
 * num sino largo e musical (1 kHz, Q 0,7) e agudos numa prateleira alta (8 kHz). As prateleiras
 * não usam Q. O ganho (dB) de cada filtro vem do equalizador da faixa ou do Geral.
 */
export const EQ_FILTERS: ReadonlyArray<{ readonly band: EqBand; readonly options: Readonly<BiquadFilterOptions> }> = [
  { band: 'low', options: { type: 'lowshelf', frequency: 100 } },
  { band: 'mid', options: { type: 'peaking', frequency: 1000, Q: 0.7 } },
  { band: 'high', options: { type: 'highshelf', frequency: 8000 } },
]

/** Rampa de cada mudança com o som passando (s): curta, sem degrau nem estalo. */
export const EQ_RAMP = FADER_RAMP

export interface EqChain {
  /** Entrada do sinal (o filtro dos graves). */
  readonly input: AudioNode
  /** Saída do sinal (o filtro dos agudos). */
  readonly output: AudioNode
  /** Os filtros, na ordem do sinal (para inspeção: gancho de desenvolvimento e testes). */
  readonly filters: readonly BiquadFilterNode[]
  /** Com o som passando: cada faixa que mudou vai ao ganho novo numa rampa curta; as outras ficam como estão. */
  set(eq: EqBands, now: number): void
  /** Nó ainda mudo (canal pré-armado, antes de tocar): os ganhos valem na hora, sem rampa. */
  prime(eq: EqBands, now: number): void
  disconnect(): void
}

/**
 * Equalizador de 3 faixas: três BiquadFilterNode em série. Os filtros ficam sempre na cadeia, mesmo
 * zerados: em 0 dB a prateleira e o sino deixam o som passar intacto, e ligar ou desligar um nó com
 * o som passando estalaria. Ganho fora de ±12 dB vai ao limite; inválido vira 0 dB.
 */
export function createEqChain(ctx: BaseAudioContext, eq: EqBands): EqChain {
  const start = sanitizeEq(eq)
  const filters = EQ_FILTERS.map(({ band, options }) => new BiquadFilterNode(ctx, { ...options, gain: start[band] }))
  for (let i = 1; i < filters.length; i++) filters[i - 1].connect(filters[i])
  /** Último ganho pedido de cada faixa: a faixa que não mudou não ganha rampa nova (nem recomeça a dela). */
  const targets: EqBands = { ...start }

  return {
    input: filters[0],
    output: filters[filters.length - 1],
    filters,
    set(next, now) {
      const wanted = sanitizeEq(next)
      EQ_FILTERS.forEach(({ band }, i) => {
        if (wanted[band] === targets[band]) return
        targets[band] = wanted[band]
        rampParam(filters[i].gain, wanted[band], EQ_RAMP, now, EQ_RAMP)
      })
    },
    prime(next, now) {
      const wanted = sanitizeEq(next)
      EQ_FILTERS.forEach(({ band }, i) => {
        targets[band] = wanted[band]
        primeParam(filters[i].gain, wanted[band], now)
      })
    },
    disconnect() {
      for (const filter of filters) filter.disconnect()
    },
  }
}
