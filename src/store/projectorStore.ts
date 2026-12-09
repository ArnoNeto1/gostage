import { create } from 'zustand'
import type { ScreenEntry } from '../projector/screenStack'
import type { ScreenApi, ScreenContent } from '../projector/view'

/**
 * Telão (só no app de Windows): os monitores ligados (o app manda), o monitor escolhido e se o operador
 * quer o telão aberto (preferências desta máquina, fora do evento), e a janela do telão aberta agora.
 * A janela é a página projector.html, aberta aqui com window.open; o app a põe no monitor escolhido.
 */

/** Um monitor ligado (desktop/Projector/ScreenInfo.cs). `id` = nome do aparelho no Windows. */
export interface ScreenInfo {
  id: string
  name: string
  width: number
  height: number
  /** O monitor da janela do GoStage. */
  hasApp: boolean
}

/**
 * Monitor do telão quando nenhum foi escolhido: o primeiro que não é o do app; senão o do app. A janela
 * Telão marca este e o "Abrir telão" abre nele (`null` = o app ainda não mandou os monitores).
 */
export function defaultTarget(screens: readonly ScreenInfo[]): string | null {
  return screens.find((s) => !s.hasApp)?.id ?? screens[0]?.id ?? null
}

/** O que fica guardado neste computador (kv `projector`). */
export interface ProjectorPrefs {
  targetId: string | null
  open: boolean
}

/** Saídas do telão para fora da página (trocadas nos testes). */
export interface ProjectorIo {
  post(message: unknown): void
  open(url: string, name: string): Window | null
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(id: unknown): void
}

const channel = (): { postMessage(m: unknown): void } | undefined =>
  (globalThis as unknown as { chrome?: { webview?: { postMessage(m: unknown): void } } }).chrome?.webview

const defaultIo: ProjectorIo = {
  post: (m) => channel()?.postMessage(m),
  open: (url, name) => globalThis.open?.(url, name) ?? null,
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as number),
}

let io: ProjectorIo = defaultIo

/** Troca as saídas (testes). Sem argumento, volta às de verdade. */
export function setProjectorIo(next?: ProjectorIo): void {
  io = next ?? defaultIo
}

const PAGE = 'projector.html'
const WINDOW_NAME = 'gostage-telao'
/** Tempo máximo para a página do telão ficar pronta. */
const READY_MS = 3000
const READY_STEP_MS = 50
/** De quanto em quanto tempo ver se a janela do telão foi fechada. */
const CLOSED_POLL_MS = 500

type PrefsListener = (prefs: ProjectorPrefs) => void
let onPrefs: PrefsListener | null = null

/** Avisa cada troca do monitor escolhido ou de "aberto" (para guardar). `loadPrefs` não avisa. */
export function onProjectorPrefsChange(listener: PrefsListener | null): void {
  onPrefs = listener
}

type ReadyListener = () => void
let onReady: ReadyListener | null = null

/** Avisa quando uma janela do telão nova fica pronta (ela começa preta: o controle mostra o que está à mostra). */
export function onProjectorScreenReady(listener: ReadyListener | null): void {
  onReady = listener
}

type TelaoWindow = Window & { gostageScreen?: ScreenApi }

let popup: TelaoWindow | null = null
let poll: unknown = null

const screenOf = (w: TelaoWindow | null): ScreenApi | null => {
  if (!w || w.closed) return null
  try {
    return w.gostageScreen ?? null
  } catch {
    return null
  }
}

function stopPoll(): void {
  if (poll !== null) io.clearInterval(poll)
  poll = null
}

interface ProjectorState {
  screens: ScreenInfo[]
  onlyOne: boolean
  targetId: string | null
  /** A janela do telão está aberta agora. */
  open: boolean
  /** O operador quer o telão aberto (guardado; reabre ao recarregar ou quando o monitor volta). */
  prefOpen: boolean
  /** Apagar telão ligado (o controle do telão mantém). */
  blank: boolean
  /** O que está ativo no telão, do mais antigo ao de cima (o controle do telão mantém; Tocando agora lê). */
  entries: ScreenEntry[]
  /** O que está no telão agora (a prévia "No telão" mostra o mesmo). */
  preview: ScreenContent

  setScreens(screens: ScreenInfo[], onlyOne: boolean): void
  /** Preferências lidas do armazenamento: não contam como troca. */
  loadPrefs(prefs: ProjectorPrefs): void
  setTarget(id: string | null): void
  /** Abre (ou devolve) o telão; `null` se a janela não abriu ou não ficou pronta em 3 s. */
  openScreen(): Promise<ScreenApi | null>
  closeScreen(): void
  /** O app fechou o telão (monitor desconectado): o operador continua querendo o telão. */
  markLost(): void
  api(): ScreenApi | null
  /** Estado inicial (testes). */
  reset(): void
}

export const useProjectorStore = create<ProjectorState>()((set, get) => {
  const notify = (): void => {
    const { targetId, prefOpen } = get()
    onPrefs?.({ targetId, open: prefOpen })
  }

  const watchClosed = (w: TelaoWindow): void => {
    stopPoll()
    poll = io.setInterval(() => {
      if (!w.closed) return
      stopPoll()
      if (popup === w) popup = null
      // Ainda marcado aberto: quem fechou foi o operador (no "lost" o app avisa antes de fechar).
      if (get().open) {
        set({ open: false, prefOpen: false })
        notify()
      }
    }, CLOSED_POLL_MS)
  }

  return {
    screens: [],
    onlyOne: false,
    targetId: null,
    open: false,
    prefOpen: false,
    blank: false,
    entries: [],
    preview: { kind: 'black' },

    setScreens: (screens, onlyOne) => set({ screens, onlyOne }),
    loadPrefs: (prefs) => set({ targetId: prefs.targetId, prefOpen: prefs.open }),
    setTarget: (id) => {
      set({ targetId: id })
      io.post({ type: 'stagecue:projector:target', id })
      notify()
    },
    openScreen: async () => {
      const ready = screenOf(popup)
      if (ready) return ready
      // O app precisa saber o monitor antes do window.open (é nele que a janela nasce). Nenhum escolhido:
      // o padrão (o marcado na janela Telão), guardado, para o app avisar "desconectado" e "voltou".
      const fallback = get().targetId === null ? defaultTarget(get().screens) : null
      if (fallback !== null) get().setTarget(fallback)
      else io.post({ type: 'stagecue:projector:target', id: get().targetId })
      const w = io.open(PAGE, WINDOW_NAME) as TelaoWindow | null
      if (!w) return null
      popup = w
      set({ open: true, prefOpen: true })
      notify()
      for (let waited = 0; waited <= READY_MS; waited += READY_STEP_MS) {
        if (w.closed) break
        const api = screenOf(w)
        if (api) {
          watchClosed(w)
          onReady?.()
          return api
        }
        await new Promise((r) => setTimeout(r, READY_STEP_MS))
      }
      if (popup === w) popup = null
      if (!w.closed) w.close()
      set({ open: false })
      return null
    },
    closeScreen: () => {
      stopPoll()
      const w = popup
      popup = null
      set({ open: false, prefOpen: false })
      notify()
      if (w && !w.closed) w.close()
    },
    markLost: () => {
      stopPoll()
      popup = null
      set({ open: false })
    },
    api: () => screenOf(popup),
    reset: () => {
      stopPoll()
      popup = null
      set({
        screens: [],
        onlyOne: false,
        targetId: null,
        open: false,
        prefOpen: false,
        blank: false,
        entries: [],
        preview: { kind: 'black' },
      })
    },
  }
})
