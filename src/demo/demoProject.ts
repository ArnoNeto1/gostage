import { AudioEngine } from '../audio/AudioEngine'
import { uniqueName } from '../backup/format'
import type { Cue, Pad } from '../domain/types'
import { importGeneratedAudio } from '../services/assetService'
import { createAndOpenProject } from '../services/projectService'
import { useProjectStore } from '../store/projectStore'
import { renderAplausos, renderEncerramento, renderEntrada, renderFanfarra, renderFundo, renderSino } from './synth'

export const DEMO_NAME = 'Demonstração do StageCue'

interface DemoSound {
  file: string
  render: () => Promise<Blob>
}

const CUES: readonly (DemoSound & { cue: Partial<Cue> })[] = [
  {
    file: 'Entrada dos formandos (demonstração).wav',
    render: renderEntrada,
    cue: {
      name: 'Entrada dos formandos',
      tag: 'entrada',
      fadeIn: 1.5,
      fadeOut: 3,
      note: 'Soltar quando o mestre de cerimônias chamar a turma.',
    },
  },
  {
    file: 'Fundo da chamada (demonstração).wav',
    render: renderFundo,
    cue: {
      name: 'Fundo da chamada dos alunos',
      tag: 'fundo',
      loop: true,
      transition: 'fadeOutOthers',
      volume: 0.7,
      note: 'Fica repetindo durante a chamada. Ao fim da lista: Abaixar no canal.',
    },
  },
  {
    file: 'Encerramento (demonstração).wav',
    render: renderEncerramento,
    cue: {
      name: 'Encerramento',
      tag: 'encerramento',
      transition: 'crossfade',
      crossfadeDuration: 4,
      trimOut: 35,
      fadeOut: 4,
      note: 'Entra em transição cruzada de 4 s por cima do fundo e termina sozinha aos 35 s.',
    },
  },
]

const PADS: readonly (DemoSound & { slot: number; pad: Partial<Pad> })[] = [
  { file: 'Aplausos (demonstração).wav', render: renderAplausos, slot: 0, pad: { name: 'Aplausos', color: 'amber', mode: 'overlap' } },
  { file: 'Fanfarra (demonstração).wav', render: renderFanfarra, slot: 1, pad: { name: 'Fanfarra', color: 'red', mode: 'retrigger' } },
  { file: 'Sino (demonstração).wav', render: renderSino, slot: 2, pad: { name: 'Sino', color: 'cyan', mode: 'overlap' } },
]

/**
 * Cria e abre um evento de teste com 3 trilhas no roteiro e aplausos, fanfarra e sino nos pads
 * (banco A, teclas 1–3). Todo o áudio é sintetizado aqui mesmo, sem internet.
 */
export async function createDemoEvent(onProgress?: (message: string) => void): Promise<void> {
  const names = useProjectStore.getState().projects.map((p) => p.name)
  await createAndOpenProject(uniqueName(DEMO_NAME, names))
  const total = CUES.length + PADS.length
  let step = 0
  const make = async (sound: DemoSound): Promise<string> => {
    step += 1
    onProgress?.(`Gerando áudio ${step} de ${total}…`)
    return (await importGeneratedAudio(await sound.render(), sound.file)).id
  }

  for (const spec of CUES) {
    const assetId = await make(spec)
    useProjectStore.getState().addCue({ ...spec.cue, assetId })
  }
  const padAssets: string[] = []
  for (const spec of PADS) {
    const assetId = await make(spec)
    useProjectStore.getState().setPad('A', spec.slot, { ...spec.pad, assetId })
    padAssets.push(assetId)
  }
  AudioEngine.get().preparePads(padAssets)
  // A demonstração chega pronta, como um evento recém-aberto: montar não vira passos de Desfazer.
  useProjectStore.getState().clearHistory()
}
