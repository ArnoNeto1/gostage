import type { DuckMode } from '../domain/types'
import type { DialogId, LibraryTarget } from '../store/uiStore'
import { DEFAULT_KEYMAP, findShortcut, type KeyMap, type ShortcutId } from './keymap'
import { letterOf, worksWhileTyping } from './keyRules'

/** Pad do banco ativo pelo slot (0–11). */
export type PadKeyAction = `pad:${number}`

export type KeyAction =
  | 'go'
  | 'panic'
  /** F no padrão: Abaixar tudo, ou Subir tudo se alguma faixa está abaixada (decidido pelo estado, no controlador). */
  | 'lowerRaiseAll'
  /** Shift+F no padrão: Abaixar e parar tudo (o fade que para a música). */
  | 'lowerStopAll'
  /** B no padrão: Apagar telão (liga/desliga a tela fixa por cima de tudo; o som não muda). */
  | 'projectorBlank'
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

/**
 * O teclado numérico, atalho extra dos 10 primeiros efeitos do banco ativo (as teclas dos efeitos ficam
 * no mapa do operador: 1–9, 0, Q, W no padrão). A tecla Num que o operador der a outra ação fica com ela.
 */
const NUMPAD_SLOTS: Readonly<Partial<Record<string, number>>> = {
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
  duckMode: DuckMode
  /** Passador de slides ligado nesta máquina: as teclas dele (PageDown e PageUp no padrão) tocam e voltam. */
  presenterRemote: boolean
  /** As teclas do operador (preferência desta máquina); ausente = as teclas padrão. */
  keymap?: KeyMap
  /** Trocando a tecla de um atalho: a tecla apertada é da troca, nenhuma ação dispara. */
  capturing?: boolean
}

/** O que os atalhos olham na tela (o estado da interface, em `useUiStore`). */
export interface HotkeyScreen {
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
    duckMode,
    presenterRemote: screen.presenterRemote,
  }
}

/** A troca de tecla só vale com a janela de trocar teclas aberta: uma troca esquecida nunca deixa o teclado mudo. */
export function captureActive(capturing: ShortcutId | null, dialog: DialogId | null): boolean {
  return capturing !== null && dialog === 'keys'
}

/**
 * Traduz uma tecla em ação, pelas teclas do operador (`ctx.keymap`; ausente = as padrão). Regras de segurança:
 * - Trocando a tecla de um atalho (`ctx.capturing`), nada dispara, nem o Parar tudo: a tecla é da troca. Só
 *   soltar a tecla do Microfone continua soltando (o microfone nunca fica preso).
 * - Parar tudo (Shift+Esc no padrão) funciona com qualquer janela aberta e segurando a tecla. Num campo de
 *   texto, só se a tecla dele não escreve nem edita texto (`worksWhileTyping`: Esc, F2–F24, Pause; Ctrl ou
 *   Alt + tecla que não é comando de edição): digitar o nome de uma faixa nunca para o evento.
 * - Esc sozinho nunca dispara nada (e não pode ser escolhido: cancela a troca).
 * - Foco em campo de texto ou modal aberto: nenhum outro atalho age.
 * - Repetição automática da tecla é ignorada (segurar Espaço não dispara várias cues).
 * - A tecla vale com os modificadores dela (Shift, Ctrl, Alt); Shift junto de uma tecla sem modificador vale
 *   a ação dela, se o Shift + tecla não for de outra (`findShortcut`). AltGr (Ctrl+Alt) nunca é atalho, menos o
 *   Parar tudo numa tecla que não escreve (AltGr + Shift + Esc para tudo, como sempre); as outras teclas com
 *   Ctrl/Alt/Cmd que não são do operador ficam com o navegador (Ctrl+F, Ctrl+D...).
 * - Teclas fixas, fora do mapa: Desfazer (Ctrl+Z) e Refazer (Ctrl+Y ou Ctrl+Shift+Z; Cmd no Mac); num
 *   campo de texto fica o Ctrl+Z do próprio campo; das janelas, só o editor de faixa/efeito os deixa valer (é onde a maioria das edições acontece, e os sliders de lá não têm
 *   desfazer próprio). Imprimir (Ctrl+P). O guia (F1 ou ?).
 * - Passador de slides (PageDown/PageUp no padrão) só age com a opção ligada; desligada, a tecla fica com
 *   o navegador.
 * - Foco num slider: as teclas que ele usa (setas, PageUp/PageDown, Home, End) ficam com ele, menos as do
 *   passador (o clique do passador nunca mexe num volume por engano).
 * - O teclado numérico toca os 10 primeiros efeitos, menos a tecla Num que o operador deu a outra ação.
 * - Recarregar a página (F5, Shift+F5, Ctrl+R, Ctrl+Shift+R, Cmd+R e a tecla de recarregar): com o
 *   passador ligado, a tecla é só engolida ('swallow'), com qualquer foco e janela. Sem passador, fica
 *   com o navegador.
 */
export function resolveKeyAction(e: KeyEventLike, ctx: HotkeyContext): KeyAction | null {
  const keymap = ctx.keymap ?? DEFAULT_KEYMAP
  if (e.type === 'keyup') {
    // Soltar a tecla do Microfone sempre libera o push-to-duck, mesmo que o foco tenha mudado enquanto segurava
    // e no meio de uma troca de tecla.
    const duck = keymap.duck
    return duck !== null && e.code === duck.code && ctx.duckMode === 'push' ? 'duckRelease' : null
  }
  if (ctx.capturing) return null
  // O botão de apresentação dos passadores comuns (Logitech R400/R500 e genéricos) manda F5 ou
  // Shift+F5. Recarregar desliga o motor, e o "Recarregar o site?" do navegador congela a página, e com
  // ela o relógio do motor (cortes de fim, emendas). Vale até segurando a tecla. Nunca é outro atalho
  // (nem o Parar tudo com Ctrl junto).
  if (isReloadKey(e)) return ctx.presenterRemote ? 'swallow' : null
  // Ctrl+Alt é o AltGr do Windows (caracteres especiais): nunca é Desfazer/Refazer.
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const letter = letterOf(e)
    // Ctrl+P (e Ctrl+Shift+P): a impressão do navegador pausa a página inteira — emendas, contadores
    // e atalhos param até a janela fechar — e imprimiria a tela do app. Vira o "Imprimir roteiro",
    // que espera o silêncio. Vale com qualquer foco e janela (o controlador decide se abre).
    if (letter === 'p') return 'print'
    if (letter === 'z' || letter === 'y') {
      if (ctx.focus === 'text' || e.repeat || (ctx.modalOpen && !ctx.editorOpen)) return null
      return letter === 'z' && !e.shiftKey ? 'undo' : 'redo'
    }
  }
  // Guia de atalhos: F1 ou "?" (pela tecla produzida, vale no ABNT2 e no americano). Tecla fixa: nunca é
  // outro atalho.
  const help = !e.ctrlKey && !e.altKey && !e.metaKey && (e.code === 'F1' || e.key === '?')
  const shortcut = help ? null : findShortcut(keymap, e)
  if (shortcut === 'panic' && keymap.panic !== null && (ctx.focus !== 'text' || worksWhileTyping(keymap.panic))) return 'panic'
  if (ctx.focus === 'text' || ctx.modalOpen || e.repeat) return null
  if (help) return 'help'
  return shortcut === null ? numpadPad(e) : shortcutAction(shortcut, e, ctx)
}

/** Teclas que um slider usa: com o foco nele, elas continuam mexendo nele. */
const SLIDER_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'])

/** A ação de teclado de um atalho do operador, pelo contexto (passador, slider, modo do microfone). */
function shortcutAction(id: ShortcutId, e: KeyEventLike, ctx: HotkeyContext): KeyAction | null {
  // Passador de slides: como o Tocar, age até com foco num slider (o clique do passador nunca mexe num
  // volume por engano).
  if (id === 'remoteGo') return ctx.presenterRemote ? 'go' : null
  if (id === 'remotePrev') return ctx.presenterRemote ? 'selectPrev' : null
  if (ctx.focus === 'range' && SLIDER_KEYS.has(e.code)) return null
  return plainShortcutAction(id, ctx.duckMode)
}

/**
 * A ação de teclado de um atalho que não depende de passador nem de slider (a regra única do teclado e da
 * controladora MIDI). O Microfone segue o modo (segurar: `duckPress`; alternar: `duckToggle`); os outros têm
 * o nome da ação de teclado (os efeitos são `pad:0`…`pad:11`).
 */
export function plainShortcutAction(id: Exclude<ShortcutId, 'remoteGo' | 'remotePrev'>, duckMode: DuckMode): KeyAction {
  return id === 'duck' ? (duckMode === 'push' ? 'duckPress' : 'duckToggle') : id
}

/** Teclado numérico sem Ctrl, Alt ou Cmd: o efeito do slot, se a tecla não é de outra ação. */
function numpadPad(e: KeyEventLike): KeyAction | null {
  if (e.ctrlKey || e.altKey || e.metaKey) return null
  const slot = NUMPAD_SLOTS[e.code]
  return slot === undefined ? null : `pad:${slot}`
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
 * ('swallow') só tem o preventDefault: não chega a `onAction`. A tecla que dispara um atalho não segue
 * para a página: um efeito focado pelo clique tocaria de novo com Enter (o Tocar ou o Parar tudo no Enter).
 * Trocando a tecla de um atalho (`capturing` no contexto), a tecla apertada vai só para `onCapture`:
 * nenhuma ação dispara (nem o Parar tudo), e a janela (que fecharia com o Esc), o botão focado e o
 * navegador não a recebem. Ela fica com a troca até ser solta: a repetição de segurá-la também (a tecla
 * nova do Parar tudo segurada um pouco mais não para o evento).
 * Janela sem foco no meio da troca: `onCaptureCancel` cancela a troca.
 * Microfone no modo segurar: soltar a tecla que o abaixou sempre solta, mesmo no meio de uma troca ou com a
 * tecla do Microfone trocada enquanto ela estava apertada.
 */
export function installHotkeys(
  onAction: (action: Exclude<KeyAction, 'swallow'>) => void,
  getContext: () => Omit<HotkeyContext, 'focus'>,
  onCapture?: (key: KeyEventLike) => void,
  onCaptureCancel?: () => void,
): () => void {
  /** Teclas apertadas durante a troca e ainda não soltas. */
  const captured = new Set<string>()
  /** A tecla que abaixou o microfone no modo segurar (`null` = nenhuma apertada). */
  let duckKey: string | null = null
  const dispatch = (ev: KeyboardEvent, action: Exclude<KeyAction, 'swallow'>): void => {
    ev.preventDefault()
    ev.stopImmediatePropagation()
    if (action === 'duckPress') duckKey = ev.code
    else if (action === 'duckRelease') duckKey = null
    onAction(action)
  }
  const onKey = (ev: KeyboardEvent): void => {
    const context = getContext()
    const type = ev.type === 'keyup' ? 'keyup' : 'keydown'
    const key: KeyEventLike = {
      type,
      key: ev.key,
      code: ev.code,
      shiftKey: ev.shiftKey,
      ctrlKey: ev.ctrlKey,
      altKey: ev.altKey,
      metaKey: ev.metaKey,
      repeat: ev.repeat,
    }
    if (type === 'keyup' && ev.code === duckKey) {
      captured.delete(ev.code)
      dispatch(ev, 'duckRelease')
      return
    }
    const capture = type === 'keydown' && context.capturing ? onCapture : undefined
    const held = captured.has(ev.code) && (type === 'keyup' || ev.repeat)
    if (capture || held) {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      if (type === 'keyup') captured.delete(ev.code)
      else if (capture) {
        captured.add(ev.code)
        capture(key)
      }
      return
    }
    // Apertada de novo sem o soltar ter chegado (ele foi para outra janela): volta a ser uma tecla comum.
    if (type === 'keydown') captured.delete(ev.code)
    const focus = focusKind(ev.target)
    const ctx: HotkeyContext = { ...context, focus }
    // F1 nunca abre a ajuda do navegador (uma aba nova no meio do evento).
    if (ev.code === 'F1') ev.preventDefault()
    // Espaço fora de campos e de modais nunca rola a página nem "clica" o botão que estiver focado.
    if (ev.code === 'Space' && focus !== 'text' && !ctx.modalOpen) {
      ev.preventDefault()
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body) active.blur()
    }
    const action = resolveKeyAction(key, ctx)
    if (!action) return
    if (action === 'swallow') ev.preventDefault()
    else dispatch(ev, action)
  }
  // Janela perdeu o foco com a tecla do Microfone apertada: o keyup nunca chega — solta o duck.
  const onBlur = (): void => {
    captured.clear()
    duckKey = null
    // Saiu da janela no meio da troca de tecla: a troca acaba (a tecla seguinte não vira atalho sem querer).
    onCaptureCancel?.()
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
