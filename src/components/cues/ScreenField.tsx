import { Ban, Film, ImageIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { AudioEngine } from '../../audio/AudioEngine'
import { videoKey } from '../../audio/mediaSource'
import { copyScreenVideo } from '../../app/screenVideo'
import { PHOTO_ACCEPT_ATTR, SCREEN_VIDEO_ACCEPT_ATTR } from '../../domain/screen'
import type { Cue } from '../../domain/types'
import { formatDuration } from '../../lib/time'
import { importPhotoFile } from '../../services/photoService'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { ChoiceCards, type ChoiceOption } from '../common/fields'

type Choice = 'none' | 'photo' | 'video'

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * "No telão" de uma música (só no app de Windows): Nada, uma Foto ou um Vídeo sem som em loop. Entra quando a
 * música toca e sai quando ela termina ou para. Escolher Foto ou Vídeo abre o seletor; clicar de novo troca o arquivo.
 */
export function ScreenField({ cue, update }: { cue: Cue; update: (patch: Partial<Cue>) => void }) {
  const photoRef = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const photoName = useProjectStore((s) => (cue.screen?.kind === 'photo' ? s.assets[cue.screen.assetId]?.name : undefined))
  const value: Choice = cue.screen?.kind ?? 'none'

  const run = async (text: string, work: () => Promise<Partial<Cue>>): Promise<void> => {
    setBusy(text)
    try {
      update(await work())
    } catch (err) {
      useUiStore.getState().pushToast('error', errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const videoNote = (): string => {
    if (cue.screen?.kind !== 'video') return 'Escolha um vídeo: toca mudo, repetindo enquanto a música toca.'
    const { file, duration } = cue.screen.video
    if (!AudioEngine.get().registry.hasSource(videoKey(file))) return 'Vídeo não está neste computador: clique para apontar o arquivo.'
    return `Vídeo de ${formatDuration(duration)}, mudo e repetindo. Clique para trocar.`
  }

  const options: ReadonlyArray<ChoiceOption<Choice>> = [
    { value: 'none', title: 'Nada', description: 'O telão segue como está.', icon: <Ban size={16} aria-hidden /> },
    {
      value: 'photo',
      title: busy === 'photo' ? 'Foto (importando…)' : 'Foto',
      description: photoName ? `${photoName}. Clique para trocar.` : 'Escolha uma foto (JPG, PNG ou WebP).',
      icon: <ImageIcon size={16} aria-hidden />,
    },
    {
      value: 'video',
      title: busy === 'video' ? 'Vídeo sem som em loop (copiando…)' : 'Vídeo sem som em loop',
      description: videoNote(),
      icon: <Film size={16} aria-hidden />,
    },
  ]

  const choose = (choice: Choice): void => {
    if (busy !== null) return
    if (choice === 'none') update({ screen: undefined })
    else (choice === 'photo' ? photoRef : videoRef).current?.click()
  }

  return (
    <>
      <ChoiceCards legend="No telão" value={value} options={options} onChange={choose} />
      <input
        ref={photoRef}
        type="file"
        accept={PHOTO_ACCEPT_ATTR}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void run('photo', async () => ({ screen: { kind: 'photo', assetId: (await importPhotoFile(file)).id } }))
        }}
      />
      <input
        ref={videoRef}
        type="file"
        accept={SCREEN_VIDEO_ACCEPT_ATTR}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void run('video', async () => ({ screen: { kind: 'video', video: await copyScreenVideo(file) } }))
        }}
      />
    </>
  )
}
