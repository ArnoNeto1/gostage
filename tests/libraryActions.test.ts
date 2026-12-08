import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assignPadFromFile } from '../src/app/importActions'
import { assignLibrarySound, libraryCueToast, releaseLibrary } from '../src/app/libraryActions'
import { AudioEngine } from '../src/audio/AudioEngine'
import { createProject } from '../src/domain/defaults'
import { createList, DEFAULT_LIST_ID } from '../src/domain/lists'
import { libraryGroupsFor, librarySound, type FileSound, type LibrarySound } from '../src/library/catalog'
import { loadLibraryAudio, readLibraryFile, type LibraryFileDeps } from '../src/library/libraryAudio'
import { getAsset, getProjectAssets } from '../src/persistence/assetRepo'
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
  useUiStore.setState({ library: null, dialog: null, editingPadId: null, toasts: [] })
  await closeDb()
  await deleteDB(DB_NAME)
})

describe('"Usar" um som da biblioteca', () => {
  it('slot vazio: grava o WAV no evento e cria o efeito com o nome e a cor da categoria; Desfazer tira, Refazer põe', async () => {
    const result = await assignLibrarySound(sound('ding'), { kind: 'pad', bank: 'A', slot: 0 })

    expect(result.kind).toBe('pad')
    const [pad] = pads()
    expect(pad).toMatchObject({ bank: 'A', slot: 0, name: 'Ding', color: 'cyan', mode: 'overlap', loop: false })
    expect(pad.assetId).toBe(result.asset.id)
    // O áudio entrou no evento como qualquer importado: banco, store e motor (pronto para virar efeito).
    const stored = await getAsset(result.asset.id)
    expect(stored).toMatchObject({ name: 'Ding (biblioteca).wav', mimeType: 'audio/wav', duration: 1.5, projectId: store().project?.id })
    expect(stored?.blob.size).toBe(44 + 1.5 * 48_000 * 4)
    expect(store().assets[result.asset.id]?.name).toBe('Ding (biblioteca).wav')
    expect(AudioEngine.get().registry.isPadAsset(result.asset.id)).toBe(true)

    expect(store().undo()).toBe('Criar efeito A1')
    expect(pads()).toEqual([])
    expect(store().redo()).toBe('Criar efeito A1')
    expect(pads()[0]).toMatchObject({ name: 'Ding', assetId: result.asset.id })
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

  it('efeito sem áudio guardando um corte: o som da biblioteca entra inteiro (Começo 0, Fim no fim)', async () => {
    store().setPad('A', 5, { assetId: null, name: 'Sem arquivo', trimIn: 1.5, trimOut: 3 })
    expect(pads()[0]).toMatchObject({ trimIn: 1.5, trimOut: 3 })

    const result = await assignLibrarySound(sound('ding'), { kind: 'pad', bank: 'A', slot: 5 })

    expect(pads()[0]).toMatchObject({ name: 'Ding', assetId: result.asset.id, trimIn: 0, trimOut: null })
  })

  it('efeito que era música: o som da biblioteca limpa título e autores e desliga a chave do ECAD', async () => {
    store().setPad('A', 6, { assetId: 'velho', name: 'Abertura', songTitle: 'Parabéns pra Você', songAuthors: 'Hill', ecad: true })

    await assignLibrarySound(sound('ding'), { kind: 'pad', bank: 'A', slot: 6 })

    expect(pads()[0]).toMatchObject({ songTitle: '', songAuthors: '', ecad: false })
  })

  it('passagem de som num slot vazio nasce liga-desliga, repetindo (liga, confere as caixas, desliga)', async () => {
    await assignLibrarySound(sound('ruido-rosa'), { kind: 'pad', bank: 'A', slot: 11 })
    expect(pads()[0]).toMatchObject({ slot: 11, name: 'Ruído rosa', color: 'slate', mode: 'toggle', loop: true })
  })

  it('roteiro: faixa nova no fim, com o nome do som; Desfazer tira', async () => {
    store().addCue({ name: 'Entrada' })
    const result = await assignLibrarySound(sound('contagem'), { kind: 'cue', listId: DEFAULT_LIST_ID })

    expect(cues().map((cue) => cue.name)).toEqual(['Entrada', 'Contagem com bipes'])
    expect(result.kind === 'cue' && result.cue.assetId).toBe(result.asset.id)
    expect((await getAsset(result.asset.id))?.name).toBe('Contagem com bipes (biblioteca).wav')
    expect(store().undo()).toBe('Adicionar faixa “Contagem com bipes”')
    expect(cues().map((cue) => cue.name)).toEqual(['Entrada'])
  })

  it('várias listas: o som entra na lista do clique, mesmo com outra aba aberta na hora em que fica pronto', async () => {
    const festa = { ...createList('Festa'), id: 'festa' }
    useProjectStore.setState((s) => ({ project: s.project && { ...s.project, lists: [...s.project.lists, festa] } }))
    useUiStore.setState({ activeListId: DEFAULT_LIST_ID })
    const result = await assignLibrarySound(sound('contagem'), { kind: 'cue', listId: 'festa' })
    expect(result.kind === 'cue' && result.cue.listId).toBe('festa')
    const project = store().project
    expect(project && libraryCueToast('Contagem', project, 'festa')).toBe('“Contagem” entrou no fim da lista «Festa».')
    // Com uma lista só, o texto de sempre.
    expect(libraryCueToast('Contagem', createProject('Outro'), DEFAULT_LIST_ID)).toBe('“Contagem” entrou no fim do roteiro.')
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
  it('abre com o destino pedido e fecha ao abrir outra janela', () => {
    const ui = useUiStore.getState()
    ui.openLibrary({ kind: 'pad', bank: 'A', slot: 2 })
    expect(useUiStore.getState().library).toEqual({ kind: 'pad', bank: 'A', slot: 2 })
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

describe('passagem de som: só na mesa de efeitos', () => {
  it('a janela aberta pelo roteiro não mostra a passagem de som; a da mesa mostra', () => {
    const categories = (kind: 'pad' | 'cue'): string[] => libraryGroupsFor(kind).map((group) => group.category.id)
    expect(categories('pad')).toContain('passagem')
    expect(categories('cue')).toEqual(categories('pad').filter((id) => id !== 'passagem'))
  })

  it('tom e ruído rosa não viram faixa do roteiro (o nivelamento das músicas mudaria os −18 dBFS)', async () => {
    for (const id of ['tom-1khz', 'ruido-rosa']) {
      await expect(assignLibrarySound(sound(id), { kind: 'cue', listId: DEFAULT_LIST_ID })).rejects.toThrow('fica só na mesa de efeitos')
    }
    expect(cues()).toEqual([])
    expect(store().assets).toEqual({})
  })
})

/**
 * Som de arquivo cuja leitura só termina quando o teste manda (`finish`): o "Usar" fica esperando
 * nele, como na leitura de um arquivo do disco.
 */
function slowSound(): { sound: FileSound; finish(): void } {
  const slow: FileSound = {
    id: 'aplausos-lentos',
    name: 'Aplausos lentos',
    category: 'publico',
    origin: 'gravacao',
    file: 'aplausos-lentos.ogg',
    duration: 2.5,
    license: 'CC0 1.0',
    credit: 'Teste',
  }
  let finish = (): void => undefined
  const response = new Promise<Response>((resolve) => {
    finish = () => resolve(new Response(new Uint8Array(1000)))
  })
  void loadLibraryAudio(slow, { fetch: () => response, probeDuration: async () => 2.5 })
  return { sound: slow, finish }
}

describe('"Usar" que termina depois de a situação mudar', () => {
  it('nada mudou no meio: o som entra', async () => {
    const { sound: slow, finish } = slowSound()
    const use = assignLibrarySound(slow, { kind: 'pad', bank: 'A', slot: 0 }, new AbortController().signal)
    finish()
    expect((await use).kind).toBe('pad')
    expect(pads()[0]).toMatchObject({ name: 'Aplausos lentos' })
  })

  it('trocou de evento no meio: o som não entra em nenhum dos dois', async () => {
    const first = store().project?.id ?? ''
    const { sound: slow, finish } = slowSound()
    const use = assignLibrarySound(slow, { kind: 'cue', listId: DEFAULT_LIST_ID })
    const other = createProject('Outra formatura')
    useProjectStore.setState({ project: other, assets: {}, history: EMPTY_HISTORY })
    finish()
    await expect(use).rejects.toThrow('“Aplausos lentos” não entrou: o evento foi trocado')
    expect(cues()).toEqual([])
    expect(await getProjectAssets(first)).toEqual([])
    expect(await getProjectAssets(other.id)).toEqual([])
  })

  it('a janela fechou no meio (abortado): o efeito que estava ali fica como estava', async () => {
    store().setPad('B', 2, { assetId: 'velho', name: 'Abertura' })
    const before = pads()[0]
    const { sound: slow, finish } = slowSound()
    const closing = new AbortController()
    const use = assignLibrarySound(slow, { kind: 'pad', bank: 'B', slot: 2 }, closing.signal)
    closing.abort()
    finish()
    await expect(use).rejects.toThrow('“Aplausos lentos” não entrou: a biblioteca foi fechada')
    expect(pads()).toEqual([before])
    expect(await getProjectAssets(store().project?.id ?? '')).toEqual([])
  })
})

/**
 * `new Audio()` de mentira para a leitura da duração de um arquivo (probeDuration): o arquivo só
 * abre quando o teste manda (`finishReading`), como um arquivo grande ou um vídeo.
 */
class SlowAudio {
  static waiting: Array<() => void> = []
  preload = ''
  duration = Number.NaN
  currentTime = 0
  onloadedmetadata: (() => void) | null = null
  ondurationchange: (() => void) | null = null
  onerror: (() => void) | null = null
  private url = ''
  get src(): string {
    return this.url
  }
  set src(url: string) {
    this.url = url
    SlowAudio.waiting.push(() => {
      this.duration = 3
      this.onloadedmetadata?.()
    })
  }
  removeAttribute(): void {}
  load(): void {}
}

describe('arquivo do PC e biblioteca no mesmo efeito (nome de um som, áudio de outro)', () => {
  beforeEach(() => {
    vi.stubGlobal('Audio', SlowAudio)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    SlowAudio.waiting = []
  })

  const mp3 = (name: string): File => new File([new Uint8Array(100)], name, { type: 'audio/mpeg' })
  const finishReading = (): void => SlowAudio.waiting.shift()?.()

  it('um som da biblioteca entrou enquanto o arquivo importava: o arquivo não entra (nem decodifica) e avisa', async () => {
    store().setPad('A', 0, { assetId: 'velho', name: 'Abertura' })
    const importing = assignPadFromFile('A', 0, mp3('Valsa.mp3'))
    const ding = await assignLibrarySound(sound('ding'), { kind: 'pad', bank: 'A', slot: 0 })
    finishReading()

    expect(await importing).toBe(false)
    expect(pads()).toHaveLength(1)
    expect(pads()[0]).toMatchObject({ name: 'Ding', assetId: ding.asset.id })
    expect(useUiStore.getState().toasts[0]).toMatchObject({
      level: 'warning',
      message: '"Valsa.mp3" não entrou: o efeito A1 mudou durante a importação',
    })
    const discarded = Object.values(store().assets).find((asset) => asset.name === 'Valsa.mp3')
    expect(discarded && AudioEngine.get().registry.isPadAsset(discarded.id)).toBe(false)
  })

  it('o slot vazio ganhou um efeito no meio: o arquivo não entra', async () => {
    const importing = assignPadFromFile('A', 1, mp3('Hino.mp3'))
    store().setPad('A', 1, { assetId: 'outro', name: 'Outro' })
    finishReading()
    expect(await importing).toBe(false)
    expect(pads()).toHaveLength(1)
    expect(pads()[0]).toMatchObject({ name: 'Outro', assetId: 'outro' })
  })

  it('trocar o áudio de efeito que já tinha música: arquivo sem etiquetas limpa título e autores', async () => {
    store().setPad('A', 3, { assetId: 'velho', name: 'Abertura', songTitle: 'Música velha', songAuthors: 'Autor velho', ecad: true })
    const importing = assignPadFromFile('A', 3, mp3('Valsa.mp3'))
    finishReading()
    expect(await importing).toBe(true)
    const pad = pads().find((p) => p.slot === 3)
    expect(pad).toMatchObject({ name: 'Abertura', songTitle: '', songAuthors: '', ecad: true })
    expect(pad?.assetId).not.toBe('velho')
  })

  it('nada mudou no meio: o arquivo troca só o áudio (o nome fica)', async () => {
    store().setPad('A', 2, { assetId: 'velho', name: 'Abertura' })
    const importing = assignPadFromFile('A', 2, mp3('Valsa.mp3'))
    finishReading()
    expect(await importing).toBe(true)
    expect(pads()[0]).toMatchObject({ name: 'Abertura' })
    expect(pads()[0].assetId).not.toBe('velho')
    expect(useUiStore.getState().toasts).toEqual([])
  })
})
