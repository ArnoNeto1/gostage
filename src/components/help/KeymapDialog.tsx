import { Keyboard, RotateCcw, Undo2 } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { MAIN_SHORTCUT_IDS, PAD_SHORTCUT_IDS, shortcutName, type ShortcutId } from '../../app/keymap'
import { keymapWarning } from '../../app/keymapText'
import { keyParts } from '../../app/keyRules'
import { isDesktopApp } from '../../app/desktopBridge'
import { devicesLine } from '../../app/midiDialogText'
import { MIDI_SHORTCUT_IDS } from '../../app/midiMap'
import { useMidiStore } from '../../store/midiStore'
import { useKeymapStore } from '../../store/keymapStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'
import { KeyCaps } from './KeyCaps'
import { MidiCell } from './MidiCell'

const keys = () => useKeymapStore.getState()

/**
 * Trocar as teclas de atalho (o guia abre esta janela). Clicar em Trocar e apertar a
 * nova tecla: ela vale na hora, para todos os eventos desta máquina. Enquanto a janela espera a tecla,
 * nenhum atalho dispara, nem o Parar tudo (os atalhos mandam a tecla para cá); Esc cancela.
 */
export function KeymapDialog() {
  const open = useUiStore((s) => s.dialog === 'keys')
  return open ? <KeymapBody /> : null
}

function KeymapBody() {
  const close = useUiStore((s) => s.closeDialog)
  const map = useKeymapStore((s) => s.map)
  const last = useKeymapStore((s) => s.last)
  const warning = keymapWarning(map)

  // A janela fechou (Fechar, Esc, outra janela): a troca em andamento acaba junto.
  useEffect(() => () => keys().finish(), [])
  // Fechar a janela cancela o aprender (o mapa fica como está).
  useEffect(() => () => useMidiStore.getState().cancelLearning(), [])
  const desktop = isDesktopApp()
  const devices = useMidiStore((s) => s.devices)

  return (
    <Modal
      title="Trocar teclas"
      onClose={close}
      scrollBody
      footer={
        <>
          <TextButton icon={<RotateCcw size={15} aria-hidden />} onClick={() => keys().restoreDefaults()}>
            Restaurar padrões
          </TextButton>
          <TextButton icon={<Keyboard size={15} aria-hidden />} onClick={() => useUiStore.getState().openDialog('shortcuts')}>
            Voltar ao guia
          </TextButton>
        </>
      }
    >
      <p className="text-dim">Clique em Trocar e aperte a nova tecla, sozinha ou com Shift, Ctrl ou Alt. Vale para todos os eventos neste computador.</p>
      {desktop && (
        <p className="mt-3 text-sm text-dim">
          Controladora MIDI: <span className="text-ink">{devicesLine(devices)}</span>. Clique em Aprender e aperte um botão dela.
        </p>
      )}
      {warning && (
        <p role="alert" className="mt-3 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 font-semibold text-warn">
          {warning}
        </p>
      )}
      {last && (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-panel-2 px-3 py-2">
          <span className="min-w-0 flex-1">{last.message}</span>
          <TextButton icon={<Undo2 size={15} aria-hidden />} onClick={() => keys().undo()}>
            Desfazer
          </TextButton>
        </div>
      )}
      <div className="mt-4 grid gap-x-8 gap-y-6 md:grid-cols-2">
        <Group title="Roteiro e emergência">
          {MAIN_SHORTCUT_IDS.map((id) => (
            <KeyRow key={id} id={id} />
          ))}
        </Group>
        <Group title="Efeitos do banco à mostra">
          {PAD_SHORTCUT_IDS.map((id) => (
            <KeyRow key={id} id={id} />
          ))}
        </Group>
      </div>
      <p className="mt-6 text-sm text-dim">
        Teclas fixas: Ctrl + Z (Desfazer), Ctrl + Y e Ctrl + Shift + Z (Refazer), Ctrl + P (Imprimir roteiro), F1 e ? (guia de
        atalhos). O teclado numérico também toca os 10 primeiros efeitos, menos a tecla Num que for de outro atalho.
      </p>
    </Modal>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-display text-lg font-semibold text-dim">{title}</h3>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  )
}

/** Uma ação: o nome, a tecla de agora e o Trocar; esperando a tecla, o "Aperte a nova tecla…". */
function KeyRow({ id }: { id: ShortcutId }) {
  const binding = useKeymapStore((s) => s.map[id])
  const waiting = useKeymapStore((s) => s.capturing === id)
  const refusal = useKeymapStore((s) => (s.capturing === id ? s.refusal : null))
  const presenterOff = useUiStore((s) => !s.presenterRemote)
  const name = shortcutName(id)
  const remote = id === 'remoteGo' || id === 'remotePrev'
  const showMidi = isDesktopApp() && !remote && MIDI_SHORTCUT_IDS.some((m) => m === id)

  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="min-w-36 flex-1">
        {name}
        {remote && presenterOff && <span className="text-sm text-faint"> (com o passador ligado)</span>}
      </span>
      {waiting ? (
        <>
          <span role="status" className="font-semibold text-select">
            Aperte a nova tecla…
          </span>
          <TextButton onClick={() => keys().cancelCapture()}>Cancelar</TextButton>
          {refusal && (
            <p role="alert" className="w-full text-sm text-warn">
              {refusal} Aperte outra tecla, ou Esc para cancelar.
            </p>
          )}
        </>
      ) : (
        <>
          <KeyCaps parts={binding ? keyParts(binding) : null} />
          <TextButton title={`Trocar a tecla de "${name}"`} onClick={() => keys().startCapture(id)}>
            Trocar
          </TextButton>
        </>
      )}
      {showMidi && (
        <div className="flex w-full items-center gap-2 text-sm text-dim">
          <span className="shrink-0">MIDI:</span>
          <MidiCell id={id} name={name} />
        </div>
      )}
    </li>
  )
}
