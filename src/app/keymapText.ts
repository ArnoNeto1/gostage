import { DEFAULT_KEYMAP, PAD_SHORTCUT_IDS, SHORTCUT_IDS, padKeyLabel, shortcutName, type KeyMap, type ShortcutId } from './keymap'
import { codeLabel, keyLabel, sameKey, worksWhileTyping, type KeyBinding } from './keyRules'

// Textos da tela que citam uma tecla (funções puras, testadas em tests/keymapText.test.ts): sempre com a
// tecla atual do operador. Com as teclas padrão, são os textos de sempre.

/** Aviso do Parar tudo sem tecla: na troca de teclas, no guia e na checagem antes do evento. */
export const PANIC_WITHOUT_KEY =
  'O Parar tudo está sem tecla: só o botão PARAR TUDO, na tela, para tudo de uma vez. Escolha uma tecla para ele.'

/** Recusa na troca de teclas: a tecla do Parar tudo não vai para outra ação (a emergência não some sem querer). */
export const PANIC_KEY_REFUSAL = 'Essa é a tecla do Parar tudo. Para usá-la aqui, troque antes a tecla do Parar tudo.'

export function keymapWarning(map: KeyMap): string | null {
  return map.panic ? null : PANIC_WITHOUT_KEY
}

/** Aviso da troca: a tecla nova e, no conflito, a ação que ficou sem tecla. */
export function changeMessage(id: ShortcutId, binding: KeyBinding, lost: ShortcutId | null): string {
  const done = `"${shortcutName(id)}" agora é ${keyLabel(binding)}.`
  return lost === null ? done : `${done} "${shortcutName(lost)}" ficou sem tecla.`
}

export const RESTORED_MESSAGE = 'As teclas voltaram ao padrão.'

/** "1", "1 e 2", "1, 2 e 3". */
function listKeys(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`
}

/** Descrição do passador de slides nos Ajustes. */
export function presenterDescription(map: KeyMap): string {
  const play = map.remoteGo ? `${keyLabel(map.remoteGo)} toca a próxima faixa` : 'Tocar pelo passador está sem tecla'
  const back = map.remotePrev ? `${keyLabel(map.remotePrev)} volta a seleção` : 'voltar pelo passador está sem tecla'
  return `${play}; ${back}.`
}

/** Aviso de demonstração pronta: os efeitos dela ficam nos 3 primeiros da grade. */
export function demoReadyMessage(map: KeyMap): string {
  const play = map.go ? `aperte ${keyLabel(map.go)} para tocar` : 'clique em TOCAR'
  const pads = [0, 1, 2].map((slot) => padKeyLabel(map, slot))
  const effects = pads.every((label) => label !== '') ? `Efeitos nas teclas ${listKeys(pads)}.` : 'Os efeitos estão na mesa de efeitos.'
  return `Demonstração pronta: ative o áudio e ${play}. ${effects}`
}

/** As teclas dos efeitos no guia: a forma curta de sempre com as teclas padrão; trocadas, as 12 ('—' = sem tecla). */
export function padKeysForGuide(map: KeyMap): string[] {
  if (PAD_SHORTCUT_IDS.every((id) => sameKey(map[id], DEFAULT_KEYMAP[id]))) return ['1', '…', '9', '0', 'Q', 'W']
  return PAD_SHORTCUT_IDS.map((id) => {
    const binding = map[id]
    return binding ? keyLabel(binding) : '—'
  })
}

/** O teclado numérico, atalho extra dos 10 primeiros efeitos (Num 1 … Num 9, Num 0). */
const NUMPAD_CODES = ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5', 'Numpad6', 'Numpad7', 'Numpad8', 'Numpad9', 'Numpad0']

/** O teclado numérico no guia: os 10 primeiros efeitos, menos a tecla Num dada a outra ação. */
export function numpadNote(map: KeyMap): string {
  const taken = NUMPAD_CODES.filter((code) =>
    SHORTCUT_IDS.some((id) => sameKey(map[id], { code, shift: false, ctrl: false, alt: false })),
  ).map(codeLabel)
  const base = 'Teclado numérico: os 10 primeiros'
  if (taken.length === 0) return base
  return `${base}, menos ${listKeys(taken)}, ${taken.length === 1 ? 'que é de outro atalho' : 'que são de outros atalhos'}`
}

/** Trava do Esc no guia: com o Parar tudo no Shift+Esc, lembra que ele exige o Shift. */
export function escapeNote(map: KeyMap): string {
  return sameKey(map.panic, DEFAULT_KEYMAP.panic) ? 'Esc sozinho não faz nada: o Parar tudo exige o Shift junto.' : 'Esc sozinho não faz nada.'
}

/** Trava dos campos de texto e das janelas no guia, pela tecla do Parar tudo. */
export function typingNote(map: KeyMap): string {
  const locked = 'Enquanto você digita num campo ou com uma janela aberta, os atalhos não agem.'
  const editor = 'No editor de uma faixa ou de um efeito, Desfazer e Refazer também valem.'
  const panic = map.panic
  if (!panic) return `${locked} ${editor}`
  if (worksWhileTyping(panic)) {
    return `${locked} Só o Parar tudo funciona sempre (e, no editor de uma faixa ou de um efeito, também Desfazer e Refazer).`
  }
  return `${locked} O Parar tudo (${keyLabel(panic)}) age com janela aberta, mas não enquanto você digita: a tecla dele escreve ou edita texto. ${editor}`
}

/** Trava das teclas com Ctrl, Alt ou Cmd no guia: as que o operador escolheu também agem. */
export function modifierNote(map: KeyMap): string {
  const chosen = SHORTCUT_IDS.some((id) => map[id]?.ctrl === true || map[id]?.alt === true)
  const first = chosen
    ? 'Teclas com Ctrl, Alt ou Cmd ficam com o navegador, menos Desfazer, Refazer, Imprimir e as que você escolheu para os atalhos.'
    : 'Teclas com Ctrl, Alt ou Cmd ficam com o navegador, menos Desfazer, Refazer e Imprimir.'
  return `${first} Num campo de texto, o Ctrl+Z desfaz a digitação do próprio campo. O Ctrl+P abre o Imprimir roteiro, que espera o silêncio: a impressão do navegador pausaria o app inteiro.`
}
