// Link ainda vale? Depois de "Trocar código" no notebook, a aba antiga do celular tentaria reconectar para sempre com o
// código velho, e cada tentativa errada conta para o bloqueio do IP (5 erros = 30 s bloqueado). Então, quando o
// WebSocket cai sem nunca abrir, o celular pede a própria página de novo e decide pelo código da resposta.

/** Quedas seguidas sem abrir antes de conferir o link. */
export const CHECK_AFTER_FAILS = 1
/** Quanto esperar quando o notebook bloqueou este celular por tentativas erradas (o bloqueio dura 30 s). */
export const BLOCKED_WAIT_MS = 30_000
export const ROTATED_TEXT = 'Código trocado: leia o QR de novo'
export const BLOCKED_TEXT = 'Muitas tentativas: aguarde 30 s'

export type LinkCheck = { kind: 'retry' } | { kind: 'stop'; banner: string } | { kind: 'wait'; ms: number; banner: string }

/** Já caiu vezes suficientes sem abrir para conferir o link? */
export const needsLinkCheck = (failedOpens: number): boolean => failedOpens >= CHECK_AFTER_FAILS

/** O que fazer com o código HTTP da página (`null` = nem chegou ao notebook). */
export function linkCheckResult(status: number | null): LinkCheck {
  if (status === 403) return { kind: 'stop', banner: ROTATED_TEXT }
  if (status === 429) return { kind: 'wait', ms: BLOCKED_WAIT_MS, banner: BLOCKED_TEXT }
  return { kind: 'retry' }
}
