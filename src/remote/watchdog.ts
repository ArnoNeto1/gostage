// Vigia da conexão: o socket pode ficar "aberto" depois de a rede cair (tela apagada, Wi-Fi trocado). O celular manda
// ping a cada 1 s e o notebook responde, então 3 s sem ouvir nada é conexão morta.

export const STALE_MS = 3000

/** Faz `limit` ms ou mais que o notebook não manda nada? */
export const isStale = (lastHeardAt: number, now: number, limit: number = STALE_MS): boolean => now - lastHeardAt >= limit
