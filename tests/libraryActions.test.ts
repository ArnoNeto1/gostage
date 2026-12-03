import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assignLibrarySound, releaseLibrary } from '../src/app/libraryActions'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createProject } from '../src/domain/defaults'
import { librarySound, type FileSound, type LibrarySound } from '../src/library/catalog'
import { loadLibraryAudio, readLibraryFile, type LibraryFileDeps } from '../src/library/libraryAudio'
import { getAsset } from '../src/persistence/assetRepo'
import { DB_NAME, closeDb } from '../src/persistence/db'
import { EMPTY_HISTORY } from '../src/store/history'
import { useProjectStore } from '../src/store/projectStore'
import { useUiStore } from '../src/store/uiStore'

const sound = (id: string): LibrarySound => {
  const found = librarySound(id)
  if (!found) throw new Error(`sem ${id} no catálogo`)
  return found
}
const store = () => useProjectStore.getState()
const pads = () => store().project?.pads ?? []
const cues = () => store().project?.cues ?? []

beforeEach(() => {
  useProjectStore.setState({ project: createProject('Formatura'), assets: {}, history: EMPTY_HISTORY })
})

afterEach(async () => {
  releaseLibrary()
  useProjectStore.setState({ project: null, assets: {}, history: EMPTY_HISTORY })
  useUiStore.setState({ mode: 'edit', library: null, dialog: null, editingPadId: null })
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('"Usar" um som da biblioteca', () => {
  it('slot vazio: grava o WAV no evento e cria o efeito com o nome e a cor da categoria; Desfazer tira, Refazer põe', async () => {
    const result = await assignLibrarySound(sound('sino'), { kind: 'pad', bank: 'A', slot: 0 })

    expect(result.kind).toBe('pad')
    const [pad] = pads()
    expect(pad).toMatchObject({ bank: 'A', slot: 0, name: 'Sino', color: 'cyan', mode: 'overlap', loop: false })
    expect(pad.assetId).toBe(result.asset.id)
    // O áudio entrou no evento como qualquer importado: banco, store e motor (pronto para virar efeito).
    const stored = await getAsset(result.asset.id)
    expect(stored).toMatchObject({ name: 'Sino (biblioteca).wav', mimeType: 'audio/wav', duration: 4, projectId: store().project?.id })
    expect(stored?.blob.size).toBe(44 + 4 * 48_000 * 4)
    expect(store().assets[result.asset.id]?.name).toBe('Sino (biblioteca).wav')
    expect(AudioEngine.get().registry.isPadAsset(result.asset.id)).toBe(true)

    expect(store().undo()).toBe('Criar efeito A1')
    expect(pads()).toEqual([])
    expect(store().redo()).toBe('Criar efeito A1')
    expect(pads()[0]).toMatchObject({ name: 'Sino', assetId: result.asset.id })
  })

  it('efeito existente (editor do efeito): troca o áudio e o nome num passo só, o resto fica; Desfazer volta os dois', async () => {
    store().setPad('B', 3, { assetId: 'velho', name: 'Abertura', mode: 'toggle', volume: 0.7, color: 'red', trimIn: 1.5 })
    const before = pads()[0]

    const result = await assignLibrarySound(sound('gongo'), { kind: 'pad', bank: 'B', slot: 3 })

    expect(pads()).toHaveLength(1)
    expect(pads()[0]).toMatchObject({ id: before.id, name: 'Gongo', assetId: result.asset.id, mode: 'toggle', volume: 0.7, color: 'red' })
    // O corte era do áudio de antes: volta ao arquivo inteiro.
    expect(pads()[0]).toMatchObject({ trimIn: 0, trimOut: null })
    expect(store().undo()).toBe('Trocar o áudio do efeito B4')
    expect(pads()[0]).toEqual(before)
  })

  it('passagem de som num slot vazio nasce liga-desliga, repetindo (liga, confere as caixas, desliga)', async () => {
    await assignLibrarySound(sound('ruido-rosa'), { kind: 'pad', bank: 'A', slot: 11 })
    expect(pads()[0]).toMatchObject({ slot: 11, name: 'Ruído rosa', color: 'slate', mode: 'toggle', loop: true })
  })

  it('roteiro: faixa nova no fim, com o nome do som; Desfazer tira', async () => {
    store().addCue({ name: 'Entrada' })
    const result = await assignLibrarySound(sound('contagem'), { kind: 'cue' })

    expect(cues().map((cue) => cue.name)).toEqual(['Entrada', 'Contagem com bipes'])
    expect(result.kind === 'cue' && result.cue.assetId).toBe(result.asset.id)
    expect((await getAsset(result.asset.id))?.name).toBe('Contagem com bipes (biblioteca).wav')
    expect(store().undo()).toBe('Adicionar faixa “Contagem com bipes”')
    expect(cues().map((cue) => cue.name)).toEqual(['Entrada'])
  })

  it('sem evento aberto: recusa sem gravar nada', async () => {
    useProjectStore.setState({ project: null })
    await expect(assignLibrarySound(sound('ding'), { kind: 'pad', bank: 'A', slot: 0 })).rejects.toThrow('Nenhum evento aberto')
    expect(store().assets).toEqual({})
  })

  it('o som é gerado uma vez para a prévia e o "Usar"; fechar a janela esquece', async () => {
    const ding = sound('ding')
    const first = loadLibraryAudio(ding)
    expect(loadLibraryAudio(ding)).toBe(first)
    releaseLibrary()
    const again = loadLibraryAudio(ding)
    expect(again).not.toBe(first)
    expect((await again).blob.size).toBe((await first).blob.size)
  })
})

describe('sons de arquivo da biblioteca', () => {
  const applause: FileSound = {
    id: 'aplausos-teste',
    name: 'Aplausos',
    category: 'publico',
    origin: 'gravacao',
    file: 'aplausos-teste.ogg',
    duration: 2.5,
    license: 'CC0 1.0',
    credit: 'Teste',
  }

  /** Servidor de mentira: anota os endereços pedidos. */
  function deps(response: () => Response, seconds = 2.5): { urls: string[]; deps: LibraryFileDeps } {
    const urls: string[] = []
    return {
      urls,
      deps: {
        fetch: async (url) => {
          urls.push(url)
          return response()
        },
        probeDuration: async () => seconds,
      },
    }
  }

  it('lê da pasta biblioteca/, com o tipo pela extensão (não pelo servidor) e a duração medida', async () => {
    const fake = deps(() => new Response(new Uint8Array(1000), { headers: { 'content-type': 'application/octet-stream' } }))
    const audio = await readLibraryFile(applause, fake.deps)
    expect(fake.urls).toEqual(['biblioteca/aplausos-teste.ogg'])
    expect(audio.blob.type).toBe('audio/ogg')
    expect(audio.blob.size).toBe(1000)
    expect(audio.duration).toBe(2.5)
  })

  it('"Usar" de um som de arquivo grava o arquivo como veio, com o nome e a extensão dele', async () => {
    const fake = deps(() => new Response(new Uint8Array(1000)))
    await loadLibraryAudio(applause, fake.deps)
    const result = await assignLibrarySound(applause, { kind: 'pad', bank: 'A', slot: 4 })
    expect(pads()[0]).toMatchObject({ name: 'Aplausos', color: 'amber' })
    expect(await getAsset(result.asset.id)).toMatchObject({ name: 'Aplausos (biblioteca).ogg', mimeType: 'audio/ogg', size: 1000, duration: 2.5 })
  })

  it('arquivo ausente, vazio ou ilegível: frase clara com o nome do som', async () => {
    const missing = deps(() => new Response('não achou', { status: 404 }))
    await expect(readLibraryFile(applause, missing.deps)).rejects.toThrow('“Aplausos” não está nos arquivos deste GoStage (aplausos-teste.ogg).')
    const offline = { fetch: () => Promise.reject(new TypeError('Failed to fetch')), probeDuration: async () => 1 }
    await expect(readLibraryFile(applause, offline)).rejects.toThrow('não está nos arquivos deste GoStage')
    const empty = deps(() => new Response(new Uint8Array(0)))
    await expect(readLibraryFile(applause, empty.deps)).rejects.toThrow('vazio ou grande demais')
    const unreadable = deps(() => new Response(new Uint8Array(10)), 0)
    await expect(readLibraryFile(applause, unreadable.deps)).rejects.toThrow('o navegador não conseguiu abrir este áudio')
  })
})

describe('janela da biblioteca', () => {
  it('só abre no modo edição; fecha ao entrar no ao vivo e ao abrir outra janela', () => {
    const ui = useUiStore.getState()
    ui.setMode('live')
    ui.openLibrary({ kind: 'cue' })
    expect(useUiStore.getState().library).toBeNull()

    ui.setMode('edit')
    ui.openLibrary({ kind: 'pad', bank: 'A', slot: 2 })
    expect(useUiStore.getState().library).toEqual({ kind: 'pad', bank: 'A', slot: 2 })
    ui.setMode('live')
    expect(useUiStore.getState().library).toBeNull()

    ui.setMode('edit')
    ui.openLibrary({ kind: 'cue' })
    ui.openDialog('events')
    expect(useUiStore.getState().library).toBeNull()
  })

  it('abre por cima do editor do efeito, que continua aberto', () => {
    const ui = useUiStore.getState()
    ui.openPadEditor('pad-1')
    ui.openLibrary({ kind: 'pad', bank: 'A', slot: 0 })
    expect(useUiStore.getState()).toMatchObject({ editingPadId: 'pad-1', library: { kind: 'pad', bank: 'A', slot: 0 } })
    ui.closeLibrary()
    expect(useUiStore.getState()).toMatchObject({ editingPadId: 'pad-1', library: null })
  })
})
