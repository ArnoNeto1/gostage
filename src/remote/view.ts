import type { RemoteState } from './protocol'

// O que a tela do celular mostra (função pura, testada em tests/remoteView.test.ts).

export type LastStatus = 'sent' | 'ok' | 'refused' | 'late' | 'unavailable' | 'unconfirmed' | 'notSent'

export interface RemoteViewInput {
  conn: 'connecting' | 'open' | 'closed'
  /** A página do GoStage no notebook está no ar (mensagem `page` do host). */
  page: boolean
  state: RemoteState | null
  /** Quanto somar ao Date.now() do celular para obter o do notebook (clock.ts). */
  offset: number
  /** Date.now() do celular. */
  now: number
  /** O último toque e o que aconteceu com ele. */
  last: { id: string; status: LastStatus } | null
}

export interface RemoteViewModel {
  banner: string | null
  playing: string | null
  remaining: string | null
  /** Contagem do Esperar, quando há um correndo. */
  wait: string | null
  next: string
  goLabel: string
  goEnabled: boolean
  lowerLabel: 'ABAIXAR' | 'SUBIR'
  lowerEnabled: boolean
  micLabel: string
  micOn: boolean
  panicEnabled: boolean
  notice: string | null
}

const MIC_LABEL = { auto: 'Automático (voz)', held: 'Voz segurada', on: 'MICROFONE ligado', off: 'MICROFONE' } as const

function clock(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** No celular é "lista", não "roteiro". */
function nextText(caption: string): string {
  if (caption.endsWith('Fim do roteiro')) return `${caption.slice(0, -'Fim do roteiro'.length)}Fim da lista`
  if (caption === 'Roteiro vazio') return 'Lista vazia'
  return caption
}

function noticeText(status: LastStatus | undefined): string | null {
  switch (status) {
    case 'notSent':
    case 'late':
    case 'unavailable':
      return 'Não enviado'
    case 'unconfirmed':
      return 'Não confirmado, confira o som'
    default:
      return null
  }
}

export function remoteView({ conn, page, state, offset, now, last }: RemoteViewInput): RemoteViewModel {
  const banner =
    conn === 'closed' ? 'Sem conexão' : conn === 'connecting' ? 'Conectando…' : !page ? 'Reconectando…' : !state ? 'Conectando…' : null
  const usable = conn === 'open' && page && state !== null
  const s = usable ? state : null
  const hostNow = now + offset
  const elapsed = state ? (hostNow - state.hostTime) / 1000 : 0
  const playing = state?.playing ?? null
  const remaining = playing && playing.remaining !== null ? clock(playing.remaining - elapsed) : null
  const mic = state?.mic ?? 'off'
  return {
    banner,
    playing: playing ? `${playing.number} · ${playing.name}` : null,
    remaining,
    wait: state?.wait && state.wait.until > hostNow ? `Esperando ${clock((state.wait.until - hostNow) / 1000)}` : null,
    next: state ? nextText(state.go.caption) : '',
    goLabel: state?.go.action ?? 'TOCAR',
    goEnabled: !!s && s.go.enabled,
    lowerLabel: state?.lower === 'raise' ? 'SUBIR' : 'ABAIXAR',
    lowerEnabled: !!s && s.lowerEnabled,
    micLabel: MIC_LABEL[mic],
    micOn: mic !== 'off',
    panicEnabled: !!s,
    notice: noticeText(last?.status),
  }
}
