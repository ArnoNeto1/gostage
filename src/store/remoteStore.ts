import { create } from 'zustand'

// O que o app de Windows diz sobre o controle pelo celular (mensagem `stagecue:remote:status`).
export interface RemoteStatus {
  enabled: boolean
  url: string | null
  addresses: string[]
  port: number | null
  clients: number
  everConnected: boolean
  error: string | null
}

export const INITIAL_REMOTE_STATUS: RemoteStatus = {
  enabled: false,
  url: null,
  addresses: [],
  port: null,
  clients: 0,
  everConnected: false,
  error: null,
}

interface RemoteStore {
  status: RemoteStatus
  setStatus(status: RemoteStatus): void
}

export const useRemoteStore = create<RemoteStore>((set) => ({
  status: INITIAL_REMOTE_STATUS,
  setStatus: (status) => set({ status }),
}))
