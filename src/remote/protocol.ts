// Protocolo do controle pelo celular (funções puras, testadas em tests/remoteProtocol.test.ts): o que o celular
// manda (comandos) e o que o notebook devolve (o estado).

/** Prefixo das mensagens do celular que chegam ao app. */
export const REMOTE_PREFIX = 'stagecue:remote:'

export type RemoteCommand = 'go' | 'lowerRaise' | 'duck' | 'panic'
export type MicState = 'off' | 'on' | 'auto' | 'held'

export interface RemoteState {
  v: 1
  /** Áudio ativo. */
  ready: boolean
  /** O mesmo texto do botão TOCAR (`goButtonText`). */
  go: { action: string; caption: string; enabled: boolean }
  /** A faixa do roteiro mais recente que toca; `remaining` em s, `null` = desconhecido. */
  playing: { name: string; number: string; remaining: number | null } | null
  /** Esperar da aba aberta: instante (Date.now() do notebook) em que dispara. */
  wait: { until: number } | null
  /** O botão do topo: `topLowerButton(...).action`. */
  lower: 'lower' | 'raise'
  lowerEnabled: boolean
  mic: MicState
  /** Date.now() no notebook ao montar o estado. */
  hostTime: number
}

const COMMANDS: ReadonlySet<string> = new Set<RemoteCommand>(['go', 'lowerRaise', 'duck', 'panic'])
const MAX_ID = 64

/** Valida um comando vindo do celular: só `{cmd, id}` com cmd conhecido e id de texto curto; o resto vira `null`. */
export function parseRemoteCommand(raw: unknown): { cmd: RemoteCommand; id: string } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const { cmd, id } = raw as Record<string, unknown>
  if (typeof cmd !== 'string' || !COMMANDS.has(cmd)) return null
  if (typeof id !== 'string' || id.length > MAX_ID) return null
  return { cmd: cmd as RemoteCommand, id }
}

const sameRemaining = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Math.abs(a - b) < 1

/** O estado mudou de um jeito que o celular precisa saber? Ignora `hostTime` e diferenças de `remaining` menores que 1 s. */
export function stateChanged(a: RemoteState | null, b: RemoteState): boolean {
  if (!a) return true
  if (a.ready !== b.ready || a.lower !== b.lower || a.lowerEnabled !== b.lowerEnabled || a.mic !== b.mic) return true
  if (a.go.action !== b.go.action || a.go.caption !== b.go.caption || a.go.enabled !== b.go.enabled) return true
  // `until` vem de performance.now() fracionário: o mesmo Esperar varia ~1 ms a cada montagem.
  if (!a.wait || !b.wait ? a.wait !== b.wait : Math.abs(a.wait.until - b.wait.until) >= 1000) return true
  if (!a.playing || !b.playing) return a.playing !== b.playing
  return (
    a.playing.name !== b.playing.name ||
    a.playing.number !== b.playing.number ||
    !sameRemaining(a.playing.remaining, b.playing.remaining)
  )
}
