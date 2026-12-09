import { bindingRefusal, isNonTextKey, keyLabel, sameKey, type KeyBinding, type PressedKey } from './keyRules'

// O mapa de teclas do operador (funções puras, testadas em tests/keymap.test.ts): as ações que ganham
// tecla, as teclas padrão (as de sempre), a troca com conflito, a tecla apertada → ação e o formato de
// guardar e ler. O mapa é preferência desta máquina, para todos os eventos: fica no kv do app
// (services/keymapPreferences.ts), nunca no evento nem na cópia de segurança.
// Fixas (fora do mapa): Desfazer, Refazer, Imprimir e o guia (hotkeys.ts).

/** Roteiro e emergência, na ordem do guia. */
export const MAIN_SHORTCUT_IDS = [
  'go',
  'selectNext',
  'selectPrev',
  'remoteGo',
  'remotePrev',
  'duck',
  'lowerRaiseAll',
  'lowerStopAll',
  'panic',
  'projectorBlank',
] as const

/** Os 12 efeitos do banco à mostra, na ordem da grade (o slot 0–11). */
export const PAD_SHORTCUT_IDS = [
  'pad:0',
  'pad:1',
  'pad:2',
  'pad:3',
  'pad:4',
  'pad:5',
  'pad:6',
  'pad:7',
  'pad:8',
  'pad:9',
  'pad:10',
  'pad:11',
] as const

export type MainShortcutId = (typeof MAIN_SHORTCUT_IDS)[number]
export type PadShortcutId = (typeof PAD_SHORTCUT_IDS)[number]
export type ShortcutId = MainShortcutId | PadShortcutId

export const SHORTCUT_IDS: readonly ShortcutId[] = [...MAIN_SHORTCUT_IDS, ...PAD_SHORTCUT_IDS]

/** A tecla de cada ação; `null` = sem tecla (ela foi para outra ação). */
export type KeyMap = Readonly<Record<ShortcutId, KeyBinding | null>>

const NAME: Readonly<Record<MainShortcutId, string>> = {
  go: 'Tocar',
  selectNext: 'Selecionar a próxima faixa',
  selectPrev: 'Selecionar a faixa anterior',
  remoteGo: 'Passador: tocar',
  remotePrev: 'Passador: voltar a seleção',
  duck: 'Microfone',
  lowerRaiseAll: 'Abaixar tudo / Subir tudo',
  lowerStopAll: 'Abaixar e parar tudo',
  panic: 'Parar tudo',
  projectorBlank: 'Apagar telão',
}

const isPadShortcut = (id: ShortcutId): id is PadShortcutId => id.startsWith('pad:')

/** Nome da ação na tela e nos avisos: "Tocar", "Parar tudo", "1º efeito" (pela posição na grade). */
export function shortcutName(id: ShortcutId): string {
  return isPadShortcut(id) ? `${Number(id.slice(4)) + 1}º efeito` : NAME[id]
}

const plain = (code: string): KeyBinding => ({ code, shift: false, ctrl: false, alt: false })
const withShift = (code: string): KeyBinding => ({ ...plain(code), shift: true })

/** As teclas de sempre: quem nunca trocou nada não percebe diferença. */
export const DEFAULT_KEYMAP: KeyMap = Object.freeze({
  go: plain('Space'),
  selectNext: plain('ArrowDown'),
  selectPrev: plain('ArrowUp'),
  remoteGo: plain('PageDown'),
  remotePrev: plain('PageUp'),
  duck: plain('KeyD'),
  lowerRaiseAll: plain('KeyF'),
  lowerStopAll: withShift('KeyF'),
  panic: withShift('Escape'),
  projectorBlank: plain('KeyB'),
  'pad:0': plain('Digit1'),
  'pad:1': plain('Digit2'),
  'pad:2': plain('Digit3'),
  'pad:3': plain('Digit4'),
  'pad:4': plain('Digit5'),
  'pad:5': plain('Digit6'),
  'pad:6': plain('Digit7'),
  'pad:7': plain('Digit8'),
  'pad:8': plain('Digit9'),
  'pad:9': plain('Digit0'),
  'pad:10': plain('KeyQ'),
  'pad:11': plain('KeyW'),
})

/** O efeito de um slot da grade (0–11); `null` fora dela. */
export function padShortcutId(slot: number): PadShortcutId | null {
  return PAD_SHORTCUT_IDS[slot] ?? null
}

/** O nome da tecla de um efeito da grade ("1", "Q", "Shift + Z"); '' = sem tecla. */
export function padKeyLabel(map: KeyMap, slot: number): string {
  const id = padShortcutId(slot)
  const binding = id === null ? null : map[id]
  return binding ? keyLabel(binding) : ''
}

/** A ação dona da tecla (`null` = nenhuma). */
function shortcutWithKey(map: KeyMap, key: KeyBinding): ShortcutId | null {
  return SHORTCUT_IDS.find((id) => sameKey(map[id], key)) ?? null
}

/**
 * A ação da tecla apertada (`null` = nenhuma), sem olhar foco nem janela (isso fica com os atalhos, em hotkeys.ts):
 * - a tecla exata, com os modificadores dela;
 * - Parar tudo: basta apertar as teclas dele; outro modificador junto não o impede (como o Shift+Esc de sempre);
 * - Shift junto de uma tecla sem modificador vale a ação dela, se o Shift + tecla não for de outra ação
 *   (Shift + Espaço também toca, como sempre);
 * - AltGr (Ctrl + Alt, acentos e símbolos) nunca é atalho, menos o Parar tudo numa tecla que não escreve (Esc,
 *   F2–F24...): AltGr + Shift + Esc para tudo, como sempre. Com a tecla Windows/Cmd junto, só o Parar tudo.
 */
export function findShortcut(map: KeyMap, e: PressedKey): ShortcutId | null {
  // Alguns aparelhos mandam o Esc sem a posição: vale pelo nome da tecla, como sempre.
  const code = e.key === 'Escape' ? 'Escape' : e.code
  if (!code) return null
  const altGr = e.ctrlKey && e.altKey
  const pressed: KeyBinding = { code, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey }
  if (!e.metaKey && !altGr) {
    const exact = shortcutWithKey(map, pressed)
    if (exact) return exact
  }
  const panic = map.panic
  const panicKeys = panic !== null && panic.code === code && (!panic.shift || e.shiftKey) && (!panic.ctrl || e.ctrlKey) && (!panic.alt || e.altKey)
  if (panicKeys && (!altGr || isNonTextKey(code))) return 'panic'
  if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) return shortcutWithKey(map, { ...pressed, shift: false })
  return null
}

/**
 * Troca a tecla de uma ação. Conflito: a tecla sai da ação que a tinha, que fica sem tecla (`lost`). A
 * mesma tecla de agora não muda nada (devolve o mesmo mapa).
 */
export function assignKey(map: KeyMap, id: ShortcutId, binding: KeyBinding): { map: KeyMap; lost: ShortcutId | null } {
  if (sameKey(map[id], binding)) return { map, lost: null }
  const lost = SHORTCUT_IDS.find((other) => other !== id && sameKey(map[other], binding)) ?? null
  const next: Record<ShortcutId, KeyBinding | null> = { ...map, [id]: { ...binding } }
  if (lost !== null) next[lost] = null
  return { map: next, lost }
}

/** Os dois mapas dão as mesmas teclas às mesmas ações. */
export function sameKeymap(a: KeyMap, b: KeyMap): boolean {
  return SHORTCUT_IDS.every((id) => a[id] === b[id] || sameKey(a[id], b[id]))
}

/** O mapa como fica guardado no kv: a tecla de cada ação (`null` = sem tecla). */
export function serializeKeymap(map: KeyMap): Record<ShortcutId, KeyBinding | null> {
  const stored = {} as Record<ShortcutId, KeyBinding | null>
  for (const id of SHORTCUT_IDS) {
    const binding = map[id]
    stored[id] = binding ? { code: binding.code, shift: binding.shift, ctrl: binding.ctrl, alt: binding.alt } : null
  }
  return stored
}

const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,31}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Uma tecla guardada; `null` se não vale (forma errada, posição estranha ou tecla que o app recusa). */
function readBinding(value: unknown): KeyBinding | null {
  if (!isRecord(value)) return null
  const { code, shift = false, ctrl = false, alt = false } = value
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return null
  if (typeof shift !== 'boolean' || typeof ctrl !== 'boolean' || typeof alt !== 'boolean') return null
  const binding: KeyBinding = { code, shift, ctrl, alt }
  return bindingRefusal(binding) === null ? binding : null
}

/**
 * Lê o mapa guardado. Nada guardado (ou lixo): as teclas padrão. Ação desconhecida é ignorada; entrada
 * que não vale (forma errada, tecla recusada) fica com a tecla padrão; `null` guardado continua sem tecla.
 * Uma tecla nunca fica com duas ações: entre as guardadas, fica com a primeira (na ordem do guia), e a
 * tecla padrão que bate com uma guardada fica sem tecla.
 */
export function sanitizeKeymap(raw: unknown): KeyMap {
  const stored = isRecord(raw) ? raw : {}
  const map: Record<ShortcutId, KeyBinding | null> = { ...DEFAULT_KEYMAP }
  const saved: ShortcutId[] = []
  const taken = (binding: KeyBinding): boolean => saved.some((id) => sameKey(map[id], binding))
  for (const id of SHORTCUT_IDS) {
    if (!Object.hasOwn(stored, id)) continue
    const value = stored[id]
    const binding = value === null ? null : readBinding(value)
    if (value !== null && binding === null) continue
    map[id] = binding && taken(binding) ? null : binding
    saved.push(id)
  }
  for (const id of SHORTCUT_IDS) {
    const fallback = DEFAULT_KEYMAP[id]
    if (!saved.includes(id) && fallback && taken(fallback)) map[id] = null
  }
  return map
}
