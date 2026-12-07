import { create } from 'zustand'
import { DEFAULT_KEYMAP, assignKey, sameKeymap, type KeyMap, type ShortcutId } from '../app/keymap'
import { PANIC_KEY_REFUSAL, RESTORED_MESSAGE, changeMessage } from '../app/keymapText'
import { readCapture, sameKey, type PressedKey } from '../app/keyRules'

/** A última troca: o aviso e o mapa de antes, para o Desfazer da janela de trocar teclas. */
export interface KeymapChange {
  message: string
  previous: KeyMap
}

/**
 * Teclas de atalho do operador: preferência desta máquina, para todos os eventos (fora do evento e da
 * cópia). O Desfazer daqui é só da janela de trocar teclas, fora da pilha de desfazer do evento.
 */
interface KeymapState {
  map: KeyMap
  /** Ação esperando a tecla nova ("Aperte a nova tecla…"); `null` = nenhuma troca. */
  capturing: ShortcutId | null
  /** Por que a última tecla apertada na troca não vale; `null` = nada recusado. */
  refusal: string | null
  /** A última troca (o aviso e o Desfazer); `null` = nada a desfazer. */
  last: KeymapChange | null

  /** Teclas lidas do armazenamento: não conta como troca (nada a desfazer, nada a gravar). */
  load(map: KeyMap): void
  startCapture(id: ShortcutId): void
  cancelCapture(): void
  /** Tecla apertada durante a troca (vem dos atalhos globais, que não disparam nada enquanto isso). */
  captureKey(key: PressedKey & { repeat: boolean }): void
  restoreDefaults(): void
  undo(): void
  /** A janela fechou: a troca em andamento acaba e o Desfazer some. */
  finish(): void
}

type ChangeListener = (map: KeyMap) => void

let onChange: ChangeListener | null = null

/** Avisa cada troca feita pelo operador (para guardar). Ler o armazenamento (`load`) não avisa. */
export function onKeymapChange(listener: ChangeListener | null): void {
  onChange = listener
}

export const useKeymapStore = create<KeymapState>()((set, get) => {
  const change = (map: KeyMap, last: KeymapChange | null): void => {
    set({ map, last, capturing: null, refusal: null })
    onChange?.(map)
  }
  return {
    map: DEFAULT_KEYMAP,
    capturing: null,
    refusal: null,
    last: null,

    load: (map) => set({ map, capturing: null, refusal: null, last: null }),
    startCapture: (capturing) => set({ capturing, refusal: null }),
    cancelCapture: () => {
      if (get().capturing !== null || get().refusal !== null) set({ capturing: null, refusal: null })
    },
    captureKey: (key) => {
      const { capturing: id, map } = get()
      if (id === null) return
      const result = readCapture(key)
      switch (result.kind) {
        case 'wait':
          return
        case 'refuse':
          set({ refusal: result.reason })
          return
        case 'cancel':
          set({ capturing: null, refusal: null })
          return
        case 'key': {
          if (id !== 'panic' && sameKey(map.panic, result.binding)) {
            set({ refusal: PANIC_KEY_REFUSAL })
            return
          }
          const next = assignKey(map, id, result.binding)
          if (next.map === map) set({ capturing: null, refusal: null })
          else change(next.map, { message: changeMessage(id, result.binding, next.lost), previous: map })
        }
      }
    },
    restoreDefaults: () => {
      const { map } = get()
      if (sameKeymap(map, DEFAULT_KEYMAP)) set({ capturing: null, refusal: null })
      else change(DEFAULT_KEYMAP, { message: RESTORED_MESSAGE, previous: map })
    },
    undo: () => {
      const { last } = get()
      if (last) change(last.previous, null)
    },
    finish: () => set({ capturing: null, refusal: null, last: null }),
  }
})
