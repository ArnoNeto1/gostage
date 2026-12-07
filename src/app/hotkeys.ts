import type { DuckMode } from '../domain/types'
import type { DialogId, LibraryTarget, OperationMode } from '../store/uiStore'

/** Pad do banco ativo pelo slot (0–11). */
export type PadKeyAction = `pad:${number}`

export type KeyAction =
  | 'go'
  | 'panic'
  /** F: Abaixar tudo, ou Subir tudo se alguma faixa está abaixada (decidido pelo estado, no controlador). */
  | 'lowerRaiseAll'
  /** Shift+F: Abaixar e parar tudo (o fade que para a música). */
  | 'lowerStopAll'
  | 'duckToggle'
  | 'duckPress'
  | 'duckRelease'
  | 'selectNext'
  | 'selectPrev'
  | 'help'
  | 'undo'
  | 'redo'
  | 'print'
  /** Tecla só engolida (preventDefault), sem ação nenhuma: recarregar a página no meio do evento. */
  | 'swallow'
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
  /** Uma janela (editor de faixa ou de efeito, eventos, guia, impressão) está aberta. */
  modalOpen: boolean
  /** A janela aberta é o editor de uma faixa ou de um efeito: lá Desfazer/Refazer também valem. */
  editorOpen: boolean
  /** Modo ao vivo: nada muda o roteiro, então Desfazer/Refazer não agem. */
  live: boolean
  duckMode: DuckMode
  /** Passador de slides ligado nesta máquina: PageDown = TOCAR, PageUp = faixa anterior. */
  presenterRemote: boolean
}

/** O que os atalhos olham na tela (o estado da interface, em `useUiStore`). */
export interface HotkeyScreen {
  mode: OperationMode
  editingCueId: string | null
  editingPadId: string | null
  dialog: DialogId | null
  library: LibraryTarget | null
  /** A janela da separação de voz (confirmação ou erro) está aberta: ela não passa pelo uiStore. */
  separationDialog: boolean
  presenterRemote: boolean
}

/**
 * Contexto dos atalhos a partir da tela (menos o foco, que vem da tecla). A biblioteca de efeitos e a
 * janela da separação de voz são janelas: com uma delas aberta (até sobre o editor do efeito), as
 * teclas dos efeitos não disparam nada e Desfazer/Refazer esperam.
 */
export function hotkeyContext(screen: HotkeyScreen, duckMode: DuckMode): Omit<HotkeyContext, 'focus'> {
  const editing = screen.editingCueId !== null || screen.editingPadId !== null
  const other = screen.dialog !== null || screen.library !== null || screen.separationDialog
  return {
    modalOpen: editing || other,
    editorOpen: editing && !other,
    live: screen.mode === 'live',
    duckMode,
    presenterRemote: screen.presenterRemote,
  }
}

/**
 * Traduz uma tecla em ação. Regras de segurança:
 * - Shift+Esc (PANIC) funciona sempre, até dentro de campos de texto; Esc sozinho nunca dispara nada.
 * - Foco em campo de texto ou modal aberto: nenhum outro atalho age.
 * - Repetição automática da tecla é ignorada (segurar Espaço não dispara várias cues).
 * - Teclas com Ctrl/Alt/Cmd ficam com o navegador (Ctrl+F, Ctrl+D...), menos Desfazer e Refazer.
 * - Desfazer (Ctrl+Z) e Refazer (Ctrl+Y ou Ctrl+Shift+Z; Cmd no Mac): só no modo edição; num campo
 *   de texto fica o Ctrl+Z do próprio campo; das janelas, só o editor de faixa/efeito os deixa
 *   valer (é onde a maioria das edições acontece, e os sliders de lá não têm desfazer próprio).
 * - PageDown/PageUp (passador de slides) só agem com a opção ligada; desligada, ficam com o navegador.
 * - Recarregar a página (F5, Shift+F5, Ctrl+R, Ctrl+Shift+R, Cmd+R e a tecla de recarregar): com o
 *   passador ligado ou no ao vivo, a tecla é só engolida ('swallow'), com qualquer foco e janela. No
 *   modo edição sem passador, fica com o navegador.
 */
export function resolveKeyAction(e: KeyEventLike, ctx: HotkeyContext): KeyAction | null {
  const isEscape = e.key === 'Escape' || e.code === 'Escape'
  if (e.type === 'keydown' && isEscape && e.shiftKey) return 'panic'
  // O botão de apresentação dos passadores comuns (Logitech R400/R500 e genéricos) manda F5 ou
  // Shift+F5. Recarregar desliga o motor; no ao vivo, o "Recarregar o site?" do navegador congela a
  // página, e com ela o relógio do motor (cortes de fim, emendas). Vale até segurando a tecla.
  if (e.type === 'keydown' && (ctx.presenterRemote || ctx.live) && isReloadKey(e)) return 'swallow'
  if (e.type === 'keyup') {
    // Soltar D sempre libera o push-to-duck, mesmo que o foco tenha mudado enquanto segurava.
    return e.code === 'KeyD' && ctx.duckMode === 'push' ? 'duckRelease' : null
  }
  // Ctrl+Alt é o AltGr do Windows (caracteres especiais): nunca é Desfazer/Refazer.
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const letter = letterOf(e)
    // Ctrl+P (e Ctrl+Shift+P): a impressão do navegador pausa a página inteira — emendas, contadores
    // e atalhos param até a janela fechar — e imprimiria a tela do app. Vira o "Imprimir roteiro",
    // que espera o silêncio. Vale com qualquer foco e janela (o controlador decide se abre).
    if (letter === 'p') return 'print'
    if (letter === 'z' || letter === 'y') {
      if (ctx.live || ctx.focus === 'text' || e.repeat || (ctx.modalOpen && !ctx.editorOpen)) return null
      return letter === 'z' && !e.shiftKey ? 'undo' : 'redo'
    }
  }
  if (ctx.focus === 'text' || ctx.modalOpen) return null
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null
  // Guia de atalhos: F1 ou "?" (pela tecla produzida, vale no ABNT2 e no americano).
  if (e.code === 'F1' || e.key === '?') return 'help'
  switch (e.code) {
    case 'Space':
      return 'go'
    case 'KeyF':
      return e.shiftKey ? 'lowerStopAll' : 'lowerRaiseAll'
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

/**
 * Letra da tecla pelo caractere que ela produz (Ctrl+Z é o Z de qualquer teclado latino, onde quer
 * que ele fique); em teclado não latino, pela posição.
 */
function letterOf(e: KeyEventLike): string {
  const key = e.key.toLowerCase()
  if (/^[a-z]$/.test(key)) return key
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : ''
}

/**
 * Teclas que recarregam a página: F5 com qualquer modificador (Shift+F5 e Ctrl+F5 também), a tecla
 * de recarregar de alguns teclados e Ctrl+R/Cmd+R (com ou sem Shift). Ctrl+Alt+R é o AltGr: não é.
 */
function isReloadKey(e: KeyEventLike): boolean {
  if (e.code === 'F5' || e.key === 'F5' || e.code === 'BrowserRefresh' || e.key === 'BrowserRefresh') return true
  return (e.ctrlKey || e.metaKey) && !e.altKey && letterOf(e) === 'r'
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

/**
 * Instala os atalhos globais (fase de captura). Retorna a função que os remove. A tecla engolida
 * ('swallow') só tem o preventDefault: não chega a `onAction`.
 */
export function installHotkeys(
  onAction: (action: Exclude<KeyAction, 'swallow'>) => void,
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
    if (action === 'swallow') return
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
