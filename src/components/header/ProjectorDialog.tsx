import { useEffect, useRef, useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { ONLY_ONE_HINT, screenLabel } from '../../app/projectorText'
import { isPhotoFile, PHOTO_ACCEPT_ATTR } from '../../domain/screen'
import { importPhotoFile } from '../../services/photoService'
import { useProjectorStore } from '../../store/projectorStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { Modal } from '../common/Modal'

/** Janela do telão: escolha do monitor, abrir/fechar e a tela fixa (preta ou uma imagem). */
export function ProjectorDialog() {
  const open = useUiStore((s) => s.dialog === 'projector')
  return open ? <ProjectorDialogBody /> : null
}

function ProjectorDialogBody() {
  const close = useUiStore((s) => s.closeDialog)
  const screens = useProjectorStore((s) => s.screens)
  const onlyOne = useProjectorStore((s) => s.onlyOne)
  const targetId = useProjectorStore((s) => s.targetId)
  const isOpen = useProjectorStore((s) => s.open)
  const setTarget = useProjectorStore((s) => s.setTarget)
  const chosen = targetId ?? screens.find((s) => !s.hasApp)?.id ?? screens[0]?.id ?? null
  return (
    <Modal title="Telão" onClose={close} size="md">
      <div className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-display text-base font-semibold">Monitor do telão</legend>
          {screens.length === 0 && <p className="text-sm text-dim">Nenhum monitor encontrado.</p>}
          {screens.map((screen) => (
            <label key={screen.id} className="flex items-center gap-3 rounded-md border border-line bg-panel-2 px-3 py-2 text-sm">
              <input
                type="radio"
                name="telao-monitor"
                checked={chosen === screen.id}
                onChange={() => setTarget(screen.id)}
                className="h-4 w-4"
              />
              {screenLabel(screen)}
            </label>
          ))}
          {onlyOne && <p className="text-sm text-warn">{ONLY_ONE_HINT}</p>}
        </fieldset>
        <div className="flex gap-3">
          <TextButton tone="go" disabled={isOpen} onClick={() => void useProjectorStore.getState().openScreen()}>
            Abrir telão
          </TextButton>
          <TextButton tone="stop" disabled={!isOpen} onClick={() => useProjectorStore.getState().closeScreen()}>
            Fechar telão
          </TextButton>
        </div>
        <FixedScreen />
      </div>
    </Modal>
  )
}

/** "Tela fixa": o que o telão mostra quando nada está tocando. */
function FixedScreen() {
  const imageId = useProjectStore((s) => s.project?.settings.screenImageId ?? null)
  const name = useProjectStore((s) => (imageId ? s.assets[imageId]?.name : undefined))
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const set = (screenImageId: string | null): void => useProjectStore.getState().updateSettings({ screenImageId })

  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) return
    if (!isPhotoFile(file)) {
      useUiStore.getState().pushToast('error', `"${file.name}": não é uma foto aceita (JPG, PNG ou WebP).`)
      return
    }
    setBusy(true)
    try {
      set((await importPhotoFile(file)).id)
    } catch (error) {
      useUiStore.getState().pushToast('error', error instanceof Error ? error.message : 'Não deu para usar a foto.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-display text-base font-semibold">Tela fixa</h3>
      <p className="text-sm text-dim">O que o telão mostra quando nada está tocando.</p>
      <div className="flex flex-wrap items-center gap-3">
        <TextButton tone={imageId ? 'neutral' : 'select'} onClick={() => set(null)}>
          Preta
        </TextButton>
        {imageId ? (
          <>
            <Thumb assetId={imageId} />
            <span className="min-w-0 max-w-40 truncate text-sm" title={name}>
              {name ?? 'Imagem'}
            </span>
            <TextButton disabled={busy} onClick={() => fileRef.current?.click()}>
              Trocar
            </TextButton>
            <TextButton onClick={() => set(null)}>Tirar</TextButton>
          </>
        ) : (
          <TextButton disabled={busy} onClick={() => fileRef.current?.click()}>
            Imagem
          </TextButton>
        )}
        <input
          ref={fileRef}
          type="file"
          accept={PHOTO_ACCEPT_ATTR}
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            void pick(file)
          }}
        />
      </div>
    </section>
  )
}

/** Miniatura da imagem da tela fixa (a URL é do registro de áudios, devolvida ao sair). */
function Thumb({ assetId }: { assetId: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const registry = AudioEngine.get().registry
    const acquired = registry.acquireUrl(assetId)
    setUrl(acquired)
    return () => {
      if (acquired) registry.releaseUrl(assetId)
    }
  }, [assetId])
  return (
    <span className="h-9 w-16 shrink-0 overflow-hidden rounded border border-line-strong bg-black">
      {url && <img src={url} alt="" className="h-full w-full object-contain" />}
    </span>
  )
}
