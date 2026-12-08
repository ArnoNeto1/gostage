import type { RemoteStatus } from '../store/remoteStore'

export const REMOTE_FIREWALL_HINT =
  "Se o celular não abrir, confira se estão na mesma rede e se o Windows liberou o GoStage. Em rede marcada como Pública, marque também 'Redes públicas'."

/** Rótulo do botão do cabeçalho: desligado, ligado, ou ligado com N celulares. */
export function remoteButtonLabel(status: RemoteStatus): string {
  if (!status.enabled) return 'Celular'
  return status.clients > 0 ? `Celular · ${status.clients}` : 'Celular ligado'
}

/** Dica do firewall: só enquanto está ligado e nenhum celular conectou ainda. */
export function remoteHint(status: RemoteStatus): string | null {
  return status.enabled && !status.everConnected ? REMOTE_FIREWALL_HINT : null
}

export const remoteError = (status: RemoteStatus): string | null => status.error

/** "Outros endereços deste computador": o link completo (com o código) de cada endereço além do que está no QR. */
export const remoteOtherUrls = (status: RemoteStatus): string[] =>
  status.enabled ? status.urls.filter((u) => u !== status.url) : []
