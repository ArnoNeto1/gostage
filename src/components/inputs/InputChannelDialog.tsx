import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { INPUT_NAME_MAX } from '../../audio/constants'
import type { InputChannelState, InputDevice } from '../../audio/types'
import { addInputChannel, removeInputChannel, renameInputChannel, swapInputDevice } from '../../app/inputActions'
import { usePlaybackStore } from '../../store/playbackStore'
import { useUiStore, type InputDialogTarget } from '../../store/uiStore'
import { ConfirmButton, TextButton } from '../common/buttons'
import { Field, textInputClass } from '../common/fields'
import { Modal } from '../common/Modal'

const LATENCY_HINT = 'O som passa pelo computador e chega às caixas uns 20 a 50 ms depois.'

const close = (): void => useUiStore.getState().closeDialog()

/** Janela do canal de entrada: nova entrada, renomear/remover (modo edição) ou trocar o aparelho. */
export function InputChannelDialog() {
  const open = useUiStore((s) => s.dialog === 'input')
  const target = useUiStore((s) => s.inputDialog)
  return open && target ? <InputWindow key={target.kind === 'add' ? 'add' : `${target.kind}-${target.channelId}`} target={target} /> : null
}

function InputWindow({ target }: { target: InputDialogTarget }) {
  const channels = usePlaybackStore((s) => s.engine.inputs.channels)
  if (target.kind === 'add') return <DeviceForm mode="add" channel={null} />
  const channel = channels.find((c) => c.id === target.channelId)
  // O canal sumiu (removido) enquanto a janela estava aberta: nada a editar.
  if (!channel) return <Gone />
  return target.kind === 'edit' ? <EditForm channel={channel} /> : <DeviceForm mode="swap" channel={channel} />
}

function Gone() {
  return (
    <Modal title="Entrada" onClose={close} size="md" footer={<TextButton onClick={close}>Fechar</TextButton>}>
      <p className="text-sm text-dim">Esta entrada não existe mais.</p>
    </Modal>
  )
}

/** Quantos canais o aparelho entrega, se algum canal dele já abriu (senão null). */
function knownChannels(channels: InputChannelState[], deviceId: string): number | null {
  return channels.find((c) => c.deviceId === deviceId && c.deviceChannels !== null)?.deviceChannels ?? null
}

function EditForm({ channel }: { channel: InputChannelState }) {
  const [name, setName] = useState(channel.name)
  const trimmed = name.trim()
  const save = (): void => {
    if (trimmed === '') return
    if (trimmed !== channel.name) renameInputChannel(channel.id, trimmed)
    close()
  }
  return (
    <Modal
      title="Editar entrada"
      onClose={close}
      size="md"
      footer={
        <>
          <ConfirmButton
            label="Remover"
            confirmLabel="Remover mesmo?"
            icon={<Trash2 size={15} aria-hidden />}
            onConfirm={() => {
              removeInputChannel(channel.id)
              close()
            }}
          />
          <div className="flex gap-2">
            <TextButton onClick={close}>Cancelar</TextButton>
            <TextButton tone="go" disabled={trimmed === ''} onClick={save}>
              Salvar
            </TextButton>
          </div>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <Field label="Nome">
          <input
            className={textInputClass}
            value={name}
            maxLength={INPUT_NAME_MAX}
            autoFocus
            aria-label="Nome da entrada"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      </form>
    </Modal>
  )
}

const deviceText = (d: InputDevice): string => (d.named ? d.label : `${d.label} (nome provisório)`)

/** Escolha do aparelho e do canal: serve para criar a entrada e para trocar o aparelho de uma existente. */
function DeviceForm({ mode, channel }: { mode: 'add' | 'swap'; channel: InputChannelState | null }) {
  const inputs = usePlaybackStore((s) => s.engine.inputs)
  const { devices, channels, labelsAvailable } = inputs
  const [deviceId, setDeviceId] = useState(channel?.deviceId ?? devices[0]?.deviceId ?? '')
  const [side, setSide] = useState<0 | 1>(channel?.channel ?? 0)
  const [name, setName] = useState(channel?.name ?? `Entrada ${channels.length + 1}`)
  const [revealing, setRevealing] = useState(false)

  // Lista do navegador; o aparelho atual do canal entra mesmo se sumiu (a escolha mostra o que está salvo).
  const list: InputDevice[] =
    channel && !devices.some((d) => d.deviceId === channel.deviceId)
      ? [{ deviceId: channel.deviceId, label: channel.deviceLabel, groupId: channel.groupId, named: true }, ...devices]
      : devices
  const selected = list.some((d) => d.deviceId === deviceId) ? deviceId : (list[0]?.deviceId ?? '')
  const count = knownChannels(channels, selected)
  // Aparelho que já se sabe mono só oferece o canal 1; sem saber, oferece os dois.
  const twoChannels = count === null || count >= 2
  const side0: 0 | 1 = twoChannels ? side : 0
  const trimmed = name.trim()
  const canSubmit = selected !== '' && (mode === 'swap' || trimmed !== '')

  const submit = (): void => {
    if (!canSubmit) return
    if (mode === 'add') {
      // No limite de 8 a ação avisa e a janela fica aberta.
      if (addInputChannel({ deviceId: selected, channel: side0, name: trimmed }) !== null) close()
    } else if (channel) {
      swapInputDevice(channel.id, selected, side0)
      close()
    }
  }

  const reveal = async (): Promise<void> => {
    setRevealing(true)
    try {
      await AudioEngine.get().inputs.revealNames()
    } finally {
      setRevealing(false)
    }
  }

  return (
    <Modal
      title={mode === 'add' ? 'Nova entrada' : 'Trocar aparelho'}
      onClose={close}
      size="md"
      footer={
        <>
          <TextButton onClick={close}>Cancelar</TextButton>
          <TextButton tone="go" disabled={!canSubmit} onClick={submit}>
            {mode === 'add' ? 'Adicionar' : 'Trocar'}
          </TextButton>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {mode === 'add' && (
          <Field label="Nome">
            <input
              className={textInputClass}
              value={name}
              maxLength={INPUT_NAME_MAX}
              aria-label="Nome da entrada"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        )}
        <Field label="Aparelho">
          {list.length === 0 ? (
            <p className="text-sm text-warn">Nenhum aparelho de entrada encontrado.</p>
          ) : (
            <select className={textInputClass} value={selected} aria-label="Aparelho de entrada" onChange={(e) => setDeviceId(e.target.value)}>
              {list.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {deviceText(d)}
                </option>
              ))}
            </select>
          )}
        </Field>
        {!labelsAvailable && (
          <div className="flex flex-col items-start gap-1.5">
            <TextButton disabled={revealing} onClick={() => void reveal()}>
              Mostrar os nomes
            </TextButton>
            <span className="text-xs text-faint">O navegador só mostra os nomes dos aparelhos depois de você permitir o microfone.</span>
          </div>
        )}
        <Field label="Canal do aparelho">
          <select
            className={textInputClass}
            value={side0}
            aria-label="Canal do aparelho"
            onChange={(event) => setSide(Number(event.target.value) === 1 ? 1 : 0)}
          >
            <option value={0}>Canal 1</option>
            {twoChannels && <option value={1}>Canal 2</option>}
          </select>
        </Field>
        <p className="text-xs text-faint">{LATENCY_HINT}</p>
      </form>
    </Modal>
  )
}
