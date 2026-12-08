import { describe, expect, it } from 'vitest'
import {
  BLOCKED_TEXT,
  BLOCKED_WAIT_MS,
  CHECK_AFTER_FAILS,
  ROTATED_TEXT,
  linkCheckResult,
  needsLinkCheck,
} from '../src/remote/linkCheck'

describe('needsLinkCheck', () => {
  it('confere o link a partir da primeira queda sem nunca abrir', () => {
    expect(CHECK_AFTER_FAILS).toBe(1)
    expect(needsLinkCheck(0)).toBe(false)
    expect(needsLinkCheck(1)).toBe(true)
    expect(needsLinkCheck(5)).toBe(true)
  })
})

describe('linkCheckResult', () => {
  it('403: código trocado, para de tentar de vez', () => {
    expect(linkCheckResult(403)).toEqual({ kind: 'stop', banner: ROTATED_TEXT })
    expect(ROTATED_TEXT).toBe('Código trocado: leia o QR de novo')
  })

  it('429: bloqueado, espera 30 s antes de tentar de novo', () => {
    expect(linkCheckResult(429)).toEqual({ kind: 'wait', ms: BLOCKED_WAIT_MS, banner: BLOCKED_TEXT })
    expect(BLOCKED_WAIT_MS).toBe(30_000)
    expect(BLOCKED_TEXT).toBe('Muitas tentativas: aguarde 30 s')
  })

  it('link aceito, outro erro ou sem rede: segue tentando como antes', () => {
    expect(linkCheckResult(200)).toEqual({ kind: 'retry' })
    expect(linkCheckResult(503)).toEqual({ kind: 'retry' })
    expect(linkCheckResult(null)).toEqual({ kind: 'retry' })
  })
})
