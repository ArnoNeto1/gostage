import type { DuckMode } from '../domain/types'

/** Pad do banco ativo pelo slot (0–11). */
export type PadKeyAction = `pad:${number}`

export type KeyAction =
  | 'go'
  | 'panic'
  | 'fadeAll'
  | 'duckToggle'
  | 'duckPress'
  | 'duckRelease'
  | 'selectNext'
  | 'selectPrev'
  | 'help'
  | PadKeyAction

/** Teclas dos pads do banco ativo: 1–9, 0, Q, W — e o teclado numérico como atalho extra. */
const PAD_KEY_SLOTS: Readonly<Partial<Record<string, number>>> = {
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
  Digit5: 4,
  Digit6: 5,
  Digit7: 6,
  Digit8: 7,
  Digit9: 8,
  Digit0: 9,
  KeyQ: 10,
  KeyW: 11,
  Numpad1: 0,
  Numpad2: 1,
  Numpad3: 2,
  Numpad4: 3,
  Numpad5: 4,
  Numpad6: 5,
  Numpad7: 6,
  Numpad8: 7,
  Numpad9: 8,
  Numpad0: 9,
}

/** Slot do pad de uma ação de teclado, ou `null` se não for de pad. */
export function padSlotOf(action: KeyAction): number | null {
  return action.startsWith('pad:') ? Number(action.slice(4)) : null
}

/** Onde está o foco: campo de texto (digitação), slider, ou qualquer outra coisa. */
export type FocusKind = 'text' | 'range' | 'other'

export interface KeyEventLike {
  type: 'keydown' | 'keyup'
  key: string
  code: string
  shiftKey: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
  repeat: boolean
}

export interface HotkeyContext {
  focus: FocusKind
  /** Um modal (ex.: editor de cue) está aberto. */
  modalOpen: boolean
  duckMode: DuckMode
  /** Passador de slides ligado nesta máquina: PageDown = TOCAR, PageUp = faixa anterior. */
  presenterRemote: boolean
}

/**
 * Traduz uma tecla em ação. Regras de segurança:
 * - Shift+Esc (PANIC) funciona sempre, até dentro de campos de texto; Esc sozinho nunca dispara nada.
 * - Foco em campo de texto ou modal aberto: nenhum outro atalho age.
 * - Repetição automática da tecla é ignorada (segurar Espaço não dispara várias cues).
 * - Teclas com Ctrl/Alt/Cmd ficam com o navegador (Ctrl+F, Ctrl+D...).
 * - PageDown/PageUp (passador de slides) só agem com a opção ligada; desligada, ficam com o navegador.
 */
export function resolveKeyAction(e: KeyEventLike, ctx: HotkeyContext): KeyAction | null {
  const isEscape = e.key === 'Escape' || e.code === 'Escape'
  if (e.type === 'keydown' && isEscape && e.shiftKey) return 'panic'
  if (e.type === 'keyup') {
    // Soltar D sempre libera o push-to-duck, mesmo que o foco tenha mudado enquanto segurava.
    return e.code === 'KeyD' && ctx.duckMode === 'push' ? 'duckRelease' : null
  }
  if (ctx.focus === 'text' || ctx.modalOpen) return null
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null
  // Guia de atalhos: F1 ou "?" (pela tecla produzida, vale no ABNT2 e no americano).
  if (e.code === 'F1' || e.key === '?') return 'help'
  switch (e.code) {
    case 'Space':
      return 'go'
    case 'KeyF':
      return 'fadeAll'
    case 'KeyD':
      return ctx.duckMode === 'push' ? 'duckPress' : 'duckToggle'
    case 'ArrowDown':
      return ctx.focus === 'range' ? null : 'selectNext'
    case 'ArrowUp':
      return ctx.focus === 'range' ? null : 'selectPrev'
    // Passador de slides: como o Espaço, age até com foco num slider (o clique do passador nunca
    // mexe num volume por engano).
    case 'PageDown':
      return ctx.presenterRemote ? 'go' : null
    case 'PageUp':
      return ctx.presenterRemote ? 'selectPrev' : null
    default: {
      const slot = PAD_KEY_SLOTS[e.code]
      return slot === undefined ? null : `pad:${slot}`
    }
  }
}

const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week',
])

export function focusKind(target: EventTarget | null): FocusKind {
  if (!(target instanceof HTMLElement)) return 'other'
  if (target.isContentEditable) return 'text'
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return 'text'
  if (target instanceof HTMLInputElement) {
    if (target.type === 'range') return 'range'
    return TEXT_INPUT_TYPES.has(target.type) ? 'text' : 'other'
  }
  return 'other'
}

/** Instala os atalhos globais (fase de captura). Retorna a função que os remove. */
export function installHotkeys(
  onAction: (action: KeyAction) => void,
  getContext: () => Omit<HotkeyContext, 'focus'>,
): () => void {
  const onKey = (ev: KeyboardEvent): void => {
    const focus = focusKind(ev.target)
    const ctx: HotkeyContext = { ...getContext(), focus }
    const type = ev.type === 'keyup' ? 'keyup' : 'keydown'
    // F1 nunca abre a ajuda do navegador (uma aba nova no meio do evento).
    if (ev.code === 'F1') ev.preventDefault()
    // Espaço fora de campos e de modais nunca rola a página nem "clica" o botão que estiver focado.
    if (ev.code === 'Space' && focus !== 'text' && !ctx.modalOpen) {
      ev.preventDefault()
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body) active.blur()
    }
    const action = resolveKeyAction(
      {
        type,
        key: ev.key,
        code: ev.code,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        altKey: ev.altKey,
        metaKey: ev.metaKey,
        repeat: ev.repeat,
      },
      ctx,
    )
    if (!action) return
    ev.preventDefault()
    onAction(action)
  }
  // Janela perdeu o foco com D apertado: o keyup nunca chega — solta o duck.
  const onBlur = (): void => {
    if (getContext().duckMode === 'push') onAction('duckRelease')
  }
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('keyup', onKey, true)
  window.addEventListener('blur', onBlur)
  return () => {
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('keyup', onKey, true)
    window.removeEventListener('blur', onBlur)
  }
}
