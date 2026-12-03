export interface StorageStatus {
  supported: boolean
  /** `true` = o navegador não apaga os dados do evento por falta de espaço. */
  persisted: boolean
  usage: number | null
  quota: number | null
}

/**
 * Pede armazenamento persistente. Sem ele o IndexedDB é "best-effort" e o navegador
 * pode apagar áudios do evento sob pressão de disco.
 */
export async function requestPersistentStorage(): Promise<StorageStatus> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!storage) return { supported: false, persisted: false, usage: null, quota: null }

  let persisted = false
  try {
    persisted = (await storage.persisted?.()) ?? false
    if (!persisted && storage.persist) persisted = await storage.persist()
  } catch {
    persisted = false
  }

  let usage: number | null = null
  let quota: number | null = null
  try {
    const estimate = await storage.estimate()
    usage = estimate.usage ?? null
    quota = estimate.quota ?? null
  } catch {
    // estimate indisponível — segue sem números
  }
  return { supported: true, persisted, usage, quota }
}
