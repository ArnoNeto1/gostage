// Regras de uma tecla de atalho (funções puras, testadas em tests/keymap.test.ts): o nome dela na tela,
// as teclas que o app recusa, o que vale apertar na troca e o que escreve ou edita texto num campo.
// Uma tecla é o `code` do KeyboardEvent (a posição no teclado, vale em qualquer layout) com Shift, Ctrl e Alt.

/** Uma tecla de atalho: a posição no teclado (`KeyboardEvent.code`) e os modificadores. */
export interface KeyBinding {
  readonly code: string
  readonly shift: boolean
  readonly ctrl: boolean
  readonly alt: boolean
}

/** O que a tecla apertada diz (um KeyboardEvent ou o `KeyEventLike` dos atalhos). */
export interface PressedKey {
  key: string
  code: string
  shiftKey: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
}

/** O que a tecla apertada na troca faz. */
export type CaptureResult =
  /** Shift, Ctrl ou Alt sozinhos (esperando a tecla) ou a tecla segurada: continua esperando. */
  | { kind: 'wait' }
  /** Esc sozinho: desiste da troca. */
  | { kind: 'cancel' }
  /** Tecla que o app não deixa ser atalho, com o porquê. */
  | { kind: 'refuse'; reason: string }
  | { kind: 'key'; binding: KeyBinding }

const MODIFIER_CODES = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight'])
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS'])

const REFUSE = {
  modifier: 'Shift, Ctrl e Alt sozinhos não viram atalho.',
  escape: 'Esc sozinho cancela a troca.',
  altGr: 'Ctrl + Alt é o AltGr, que escreve acentos e símbolos.',
  tab: 'Tab passa de um botão a outro na tela.',
  reload: 'Esta tecla recarrega a página.',
  help: 'F1 e ? abrem o guia de atalhos.',
  print: 'Ctrl + P é o Imprimir roteiro.',
  history: 'Ctrl + Z, Ctrl + Y e Ctrl + Shift + Z são Desfazer e Refazer.',
  meta: 'A tecla Windows (Cmd, no Mac) fica com o sistema.',
  unknown: 'O app não reconhece esta tecla.',
} as const

/**
 * Letra da tecla pelo caractere que ela produz (Ctrl+Z é o Z de qualquer teclado latino, onde quer
 * que ele fique); em teclado não latino, pela posição.
 */
export function letterOf(e: Pick<PressedKey, 'key' | 'code'>): string {
  const key = e.key.toLowerCase()
  if (/^[a-z]$/.test(key)) return key
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : ''
}

export function sameKey(a: KeyBinding | null | undefined, b: KeyBinding | null | undefined): boolean {
  return !!a && !!b && a.code === b.code && a.shift === b.shift && a.ctrl === b.ctrl && a.alt === b.alt
}

/** Nomes das teclas que não são letra, número, tecla Num ou F. Pontuação: o símbolo do teclado ABNT2 (o padrão no Brasil). */
const CODE_LABEL: Readonly<Partial<Record<string, string>>> = {
  Space: 'Espaço',
  Escape: 'Esc',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Tab: 'Tab',
  CapsLock: 'Caps Lock',
  NumLock: 'Num Lock',
  ScrollLock: 'Scroll Lock',
  Pause: 'Pause',
  PrintScreen: 'Print Screen',
  ContextMenu: 'Menu',
  Backquote: "'",
  Minus: '-',
  Equal: '=',
  BracketLeft: '´',
  BracketRight: '[',
  Backslash: ']',
  Semicolon: 'Ç',
  Quote: '~',
  Comma: ',',
  Period: '.',
  Slash: ';',
  IntlRo: '/',
  IntlBackslash: '\\',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num ,',
  NumpadComma: 'Num .',
  MediaPlayPause: 'Play/Pausa',
  MediaStop: 'Parar (mídia)',
  MediaTrackNext: 'Próxima (mídia)',
  MediaTrackPrevious: 'Anterior (mídia)',
}

/** Nome de uma posição do teclado: "Espaço", "↓", "1", "Q", "Num 5", "F9"; desconhecida, o próprio código. */
export function codeLabel(code: string): string {
  const named = CODE_LABEL[code]
  if (named) return named
  const letterOrDigit = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code)
  if (letterOrDigit) return letterOrDigit[1] ?? letterOrDigit[2]
  const numpad = /^Numpad([0-9])$/.exec(code)
  if (numpad) return `Num ${numpad[1]}`
  return code
}

/** As partes do nome da tecla, na ordem de apertar: ['Ctrl', 'Shift', 'Z']. */
export function keyParts(binding: KeyBinding): string[] {
  return [...(binding.ctrl ? ['Ctrl'] : []), ...(binding.alt ? ['Alt'] : []), ...(binding.shift ? ['Shift'] : []), codeLabel(binding.code)]
}

/** O nome da tecla na tela: "Espaço", "Shift + F", "Shift + Esc". */
export function keyLabel(binding: KeyBinding): string {
  return keyParts(binding).join(' + ')
}

/**
 * Por que a tecla não pode ser atalho (`null` = pode): modificador sozinho, AltGr (Ctrl + Alt), Esc
 * sozinho (cancela a troca), Tab, recarregar a página (F5, Ctrl+R, Ctrl+Shift+R, a tecla de recarregar)
 * e as teclas fixas do app (F1, Ctrl+P, Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z). Vale para a tecla guardada também.
 */
export function bindingRefusal(binding: KeyBinding): string | null {
  const { code, shift, ctrl, alt } = binding
  if (MODIFIER_CODES.has(code)) return REFUSE.modifier
  if (ctrl && alt) return REFUSE.altGr
  if (code === 'Escape' && !shift && !ctrl && !alt) return REFUSE.escape
  if (code === 'Tab') return REFUSE.tab
  if (code === 'F5' || code === 'BrowserRefresh' || (ctrl && code === 'KeyR')) return REFUSE.reload
  if (code === 'F1') return REFUSE.help
  if (ctrl && code === 'KeyP') return REFUSE.print
  if (ctrl && (code === 'KeyZ' || code === 'KeyY')) return REFUSE.history
  return null
}

/**
 * A tecla apertada depois de "Trocar" ("Aperte a nova tecla…"). Esc sozinho cancela; Shift, Ctrl ou Alt
 * sozinhos esperam a tecla; o resto vira a tecla nova ou é recusado com o porquê. As teclas fixas valem
 * pelo que produzem, como nos atalhos: o "?" de qualquer teclado e o Ctrl + Z do QWERTZ (na posição do Y).
 */
export function readCapture(e: PressedKey & { repeat: boolean }): CaptureResult {
  if (e.repeat || MODIFIER_CODES.has(e.code) || MODIFIER_KEYS.has(e.key)) return { kind: 'wait' }
  const escape = e.code === 'Escape' || e.key === 'Escape'
  if (escape && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) return { kind: 'cancel' }
  const refuse = (reason: string): CaptureResult => ({ kind: 'refuse', reason })
  if (!escape && (!e.code || e.code === 'Unidentified')) return refuse(REFUSE.unknown)
  if (e.metaKey) return refuse(REFUSE.meta)
  if (e.key === '?') return refuse(REFUSE.help)
  if (e.ctrlKey && !e.altKey) {
    const letter = letterOf(e)
    if (letter === 'p') return refuse(REFUSE.print)
    if (letter === 'z' || letter === 'y') return refuse(REFUSE.history)
    if (letter === 'r') return refuse(REFUSE.reload)
  }
  const binding: KeyBinding = { code: escape ? 'Escape' : e.code, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey }
  const reason = bindingRefusal(binding)
  return reason === null ? { kind: 'key', binding } : refuse(reason)
}

/** Teclas que editam texto num campo (apagar, quebrar linha, andar e selecionar), com qualquer modificador. */
const EDITING_CODES = new Set([
  'Backspace', 'Delete', 'Insert', 'Enter', 'NumpadEnter', 'Tab',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
])
/** Com Ctrl, editam: selecionar tudo, copiar, colar e recortar. */
const CTRL_EDITING_CODES = new Set(['KeyA', 'KeyC', 'KeyV', 'KeyX'])
/** Teclas que não escrevem nem editam: Esc, F1–F24, Pause e afins, as de mídia. */
const NON_TEXT_CODE = /^(?:Escape|F(?:[1-9]|1[0-9]|2[0-4])|Pause|ScrollLock|PrintScreen|ContextMenu|Media[A-Za-z]+|AudioVolume[A-Za-z]+|Browser[A-Za-z]+|Launch[A-Za-z0-9]+)$/

/** A posição não escreve nem edita texto com modificador nenhum, nem com o AltGr: Esc, F1–F24, Pause e afins. */
export function isNonTextKey(code: string): boolean {
  return NON_TEXT_CODE.test(code)
}

/**
 * A tecla vale para o Parar tudo dentro de um campo de texto: ela não escreve nem edita texto. Valem Esc,
 * F2–F24, Pause e afins com qualquer modificador, e Ctrl ou Alt + tecla que não é comando de edição.
 * Não valem: letra, número, símbolo e Espaço, sozinhos ou com Shift (digitam); as teclas de edição
 * (apagar, Enter, setas, Home, End, PageUp/PageDown) com qualquer modificador; Ctrl + A, C, V e X.
 * Digitar o nome de uma faixa nunca para o evento.
 */
export function worksWhileTyping(binding: KeyBinding): boolean {
  if (EDITING_CODES.has(binding.code)) return false
  if (binding.ctrl || binding.alt) return !(binding.ctrl && CTRL_EDITING_CODES.has(binding.code))
  return isNonTextKey(binding.code)
}
