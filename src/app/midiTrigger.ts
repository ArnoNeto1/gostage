import type { DuckMode } from '../domain/types'
import { plainShortcutAction, type KeyAction } from './hotkeys'
import type { MidiShortcutId } from './midiMap'
import type { MidiEvent } from './midiMessage'

// Do botão da controladora à ação (puro, testado em tests/midiTrigger.test.ts). Só a borda de apertar
// dispara (note-on repetido e CC acima de 64 não repetem). Parar tudo exige segurar 1 s. O Microfone em
// "segurar" abaixa ao apertar e sobe ao soltar, e sobe também se a controladora some com ele apertado.

export const PANIC_HOLD_MS = 1000

export interface MidiTriggerDeps {
  dispatch(action: KeyAction): void
  duckMode(): DuckMode
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
}

export interface MidiTrigger {
  onEvent(id: MidiShortcutId, event: Pick<MidiEvent, 'pressed'>): void
  /** Solta tudo (aparelho desconectado ou lista trocada): a nota solta nesse intervalo se perderia. */
  releaseAll(): void
}

export function createMidiTrigger(deps: MidiTriggerDeps): MidiTrigger {
  /** Ações apertadas agora; `duckPush` diz se o Microfone abaixou em modo segurar (para soltar do mesmo jeito). */
  const down = new Map<MidiShortcutId, { duckPush: boolean }>()
  let panicTimer: unknown = null

  const cancelPanic = (): void => {
    if (panicTimer === null) return
    deps.clearTimer(panicTimer)
    panicTimer = null
  }

  const release = (id: MidiShortcutId): void => {
    const state = down.get(id)
    if (!state) return
    down.delete(id)
    if (id === 'panic') cancelPanic()
    else if (state.duckPush) deps.dispatch('duckRelease')
  }

  return {
    onEvent(id, event) {
      if (!event.pressed) {
        release(id)
        return
      }
      if (down.has(id)) return
      if (id === 'panic') {
        down.set(id, { duckPush: false })
        panicTimer = deps.setTimer(() => {
          panicTimer = null
          deps.dispatch('panic')
        }, PANIC_HOLD_MS)
        return
      }
      const action = plainShortcutAction(id, deps.duckMode())
      down.set(id, { duckPush: action === 'duckPress' })
      deps.dispatch(action)
    },
    releaseAll() {
      for (const id of down.keys()) release(id)
    },
  }
}
